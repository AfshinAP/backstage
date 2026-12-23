import type {
  BackstageCredentials,
  PermissionsService,
} from '@backstage/backend-plugin-api';
import {
  type Entity,
  parseEntityRef,
  stringifyEntityRef,
} from '@backstage/catalog-model';
import {
  ConflictError,
  InputError,
  NotAllowedError,
  NotFoundError,
} from '@backstage/errors';
import type { ScmIntegrationRegistry } from '@backstage/integration';
import type { CatalogService } from '@backstage/plugin-catalog-node';
import { AuthorizeResult } from '@backstage/plugin-permission-common';
import {
  type ArgoCdTarget,
  HELM_VALUES_CONFIG_ANNOTATION,
  type HelmValueChange,
  type HelmValuesConfig,
  helmValuesConfigSchema,
  type HelmValuesRenderResponse,
  type HelmValuesResponse,
  type HelmValuesSystem,
  helmValuesUpdatePermission,
  validateValue,
} from '@internal/backstage-plugin-helm-values-common';
import { createTextDiff } from '@internal/backstage-plugin-scaffolder-approvals-common';
import { parse as parseYaml } from 'yaml';
import { GitLabFiles } from './GitLabFiles';
import { readValues, writeValues } from './valuesYaml';

type Options = {
  catalog: CatalogService;
  permissions: PermissionsService;
  integrations: ScmIntegrationRegistry;
};

/**
 * The single place that decides which Systems and keys a user may change.
 * All reads and writes go through here, for the form and for the template.
 */
export class HelmValuesService {
  constructor(private readonly options: Options) {}

  async listSystems(
    credentials: BackstageCredentials,
  ): Promise<HelmValuesSystem[]> {
    // The catalog only returns what the user is allowed to read.
    const { items } = await this.options.catalog.getEntities(
      { filter: { kind: 'System' } },
      { credentials },
    );
    const systems = items.filter(
      entity => entity.metadata.annotations?.[HELM_VALUES_CONFIG_ANNOTATION],
    );
    if (!systems.length) return [];

    const decisions = await this.options.permissions.authorize(
      systems.map(entity => ({
        permission: helmValuesUpdatePermission,
        resourceRef: stringifyEntityRef(entity),
      })),
      { credentials },
    );
    return systems
      .filter((_, i) => decisions[i].result === AuthorizeResult.ALLOW)
      .map(entity => ({
        entityRef: stringifyEntityRef(entity),
        title: entity.metadata.title ?? entity.metadata.name,
        description: entity.metadata.description,
      }))
      .sort((a, b) => a.title.localeCompare(b.title));
  }

  async getValues(
    systemRef: string,
    credentials: BackstageCredentials,
  ): Promise<HelmValuesResponse> {
    const { config, commit, contents } = await this.load(
      systemRef,
      credentials,
    );
    return {
      system: systemRef,
      commit,
      files: config.files.map(file => {
        const values = readValues(
          contents.get(file.path)!,
          file.keys.map(key => key.path),
          file.path,
        );
        return {
          path: file.path,
          title: file.title ?? file.path,
          keys: file.keys.map((key, i) => ({ ...key, value: values[i] })),
        };
      }),
    };
  }

  async render(
    systemRef: string,
    changes: HelmValueChange[],
    credentials: BackstageCredentials,
  ): Promise<HelmValuesRenderResponse> {
    const { config, commit, contents, gitlab } = await this.load(
      systemRef,
      credentials,
    );

    const byFile = new Map<string, HelmValueChange[]>();
    const seen = new Set<string>();
    for (const change of changes) {
      const name = `'${change.path.join('.')}' in ${change.file}`;
      const file = config.files.find(f => f.path === change.file);
      const key = file?.keys.find(
        k => JSON.stringify(k.path) === JSON.stringify(change.path),
      );
      if (!file || !key) {
        throw new NotAllowedError(`${name} is not configured as editable`);
      }
      const id = JSON.stringify([change.file, change.path]);
      if (seen.has(id)) {
        throw new InputError(`${name} is changed more than once`);
      }
      seen.add(id);

      const problem = validateValue(key, change.newValue);
      if (problem) throw new InputError(`${name} ${problem}`);

      const [current] = readValues(
        contents.get(file.path)!,
        [key.path],
        file.path,
      );
      if (current !== change.oldValue) {
        throw new ConflictError(
          `${name} was changed by someone else since the form was opened. Reload the form and try again`,
        );
      }
      if (current === change.newValue) {
        throw new InputError(`${name} already has this value`);
      }
      byFile.set(file.path, [...(byFile.get(file.path) ?? []), change]);
    }

    const targets = new Map<string, ArgoCdTarget>();
    for (const file of config.files.filter(f => byFile.has(f.path))) {
      targets.set(JSON.stringify(file.argocd), file.argocd);
    }

    const files = [...byFile].map(([path, fileChanges]) => ({
      path,
      content: writeValues(
        contents.get(path)!,
        fileChanges.map(c => ({ path: c.path, value: c.newValue })),
        path,
      ),
    }));

    return {
      repoUrl: gitlab.repoUrl,
      projectUrl: gitlab.projectUrl,
      targetBranch: gitlab.branch,
      baseCommit: commit,
      files,
      diffs: files.map(({ path, content }) =>
        createTextDiff({
          source: 'Helm values',
          name: path,
          before: contents.get(path)!,
          after: content,
        }),
      ),
      argocdTargets: [...targets.values()],
    };
  }

  private async load(systemRef: string, credentials: BackstageCredentials) {
    const entity = await this.getAuthorizedSystem(systemRef, credentials);
    const configUrl =
      entity.metadata.annotations?.[HELM_VALUES_CONFIG_ANNOTATION];
    if (!configUrl) {
      throw new NotFoundError(
        `${systemRef} has no ${HELM_VALUES_CONFIG_ANNOTATION} annotation`,
      );
    }

    const gitlab = GitLabFiles.fromConfigUrl(
      configUrl,
      this.options.integrations,
    );
    // Everything is read at one commit, so the result is consistent.
    const commit = await gitlab.getHeadCommit();
    const config = parseConfig(
      await gitlab.readFile(gitlab.configPath, commit),
      gitlab.configPath,
    );

    // Without this, a System could be annotated with another team's project.
    if (normalizeSystemRef(config.system) !== stringifyEntityRef(entity)) {
      throw new NotAllowedError(
        `${gitlab.configPath} in ${gitlab.project} belongs to '${config.system}', not to ${systemRef}`,
      );
    }
    if (config.files.some(file => file.path === gitlab.configPath)) {
      throw new InputError(`${gitlab.configPath} must not list itself`);
    }

    const contents = new Map(
      await Promise.all(
        config.files.map(
          async file =>
            [file.path, await gitlab.readFile(file.path, commit)] as const,
        ),
      ),
    );
    return { config, commit, contents, gitlab };
  }

  private async getAuthorizedSystem(
    systemRef: string,
    credentials: BackstageCredentials,
  ): Promise<Entity> {
    const entity = await this.options.catalog.getEntityByRef(systemRef, {
      credentials,
    });
    if (!entity) throw new NotFoundError(`${systemRef} was not found`);

    const [decision] = await this.options.permissions.authorize(
      [
        {
          permission: helmValuesUpdatePermission,
          resourceRef: stringifyEntityRef(entity),
        },
      ],
      { credentials },
    );
    if (decision.result !== AuthorizeResult.ALLOW) {
      throw new NotAllowedError(
        `You are not allowed to change the Helm values of ${systemRef}`,
      );
    }
    return entity;
  }
}

function normalizeSystemRef(ref: string) {
  try {
    return stringifyEntityRef(parseEntityRef(ref, { defaultKind: 'System' }));
  } catch {
    return undefined;
  }
}

function parseConfig(content: string, path: string): HelmValuesConfig {
  let data: unknown;
  try {
    data = parseYaml(content);
  } catch (error) {
    throw new InputError(`${path} is not valid YAML`, error);
  }
  const result = helmValuesConfigSchema.safeParse(data);
  if (!result.success) {
    const issues = result.error.issues
      .map(issue => `${issue.path.join('.')}: ${issue.message}`)
      .join('; ');
    throw new InputError(`${path} is not valid: ${issues}`);
  }
  return result.data;
}

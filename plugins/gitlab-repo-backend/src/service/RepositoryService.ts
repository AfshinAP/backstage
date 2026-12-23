import type {
  AuditorService,
  AuthService,
  BackstageCredentials,
  BackstageUserPrincipal,
  PermissionsService,
} from '@backstage/backend-plugin-api';
import {
  type Entity,
  isUserEntity,
  parseEntityRef,
  stringifyEntityRef,
} from '@backstage/catalog-model';
import { InputError, NotAllowedError, NotFoundError } from '@backstage/errors';
import type { ScmIntegrationRegistry } from '@backstage/integration';
import type { CatalogService } from '@backstage/plugin-catalog-node';
import { AuthorizeResult } from '@backstage/plugin-permission-common';
import {
  GITLAB_INSTANCE_ANNOTATION,
  GITLAB_PROJECT_ANNOTATION,
  GITLAB_REPO_CONFIG_PATH,
  gitlabRepoConfigSchema,
  gitlabRepoMergePermission,
  gitlabRepoReadPermission,
  gitlabRepoUpdatePermission,
} from '@internal/backstage-plugin-gitlab-repo-common';
import { parse as parseYaml } from 'yaml';
import { GitLabClient, segment } from './GitLabClient';
import { type Project, Repository } from './Repository';

export type UserCredentials = BackstageCredentials<BackstageUserPrincipal>;

type Options = {
  auditor: AuditorService;
  auth: AuthService;
  catalog: CatalogService;
  permissions: PermissionsService;
  integrations: ScmIntegrationRegistry;
};

/** The IDE sends many requests, so project lookups are kept for a moment. */
const PROJECT_TTL_MS = 30_000;

/**
 * The single place that decides which GitLab project belongs to a System and
 * what a user may do there. The tab and the Web IDE both go through here.
 */
export class RepositoryService {
  private readonly projects = new Map<
    string,
    { expires: number; project: Promise<Project> }
  >();

  constructor(private readonly options: Options) {}

  /** Permissions are checked every time and are never cached. */
  async open(
    systemRef: string,
    credentials: UserCredentials,
  ): Promise<Repository> {
    const { auditor, catalog, permissions } = this.options;
    // The catalog only returns what the user is allowed to read.
    const entity = await catalog.getEntityByRef(systemRef, { credentials });
    if (!entity || entity.kind.toLocaleLowerCase('en-US') !== 'system') {
      throw new NotFoundError(`${systemRef} was not found`);
    }
    const resourceRef = stringifyEntityRef(entity);
    const [read, update, merge] = (
      await permissions.authorize(
        [
          { permission: gitlabRepoReadPermission, resourceRef },
          { permission: gitlabRepoUpdatePermission, resourceRef },
          { permission: gitlabRepoMergePermission, resourceRef },
        ],
        { credentials },
      )
    ).map(decision => decision.result === AuthorizeResult.ALLOW);
    if (!read) {
      throw new NotAllowedError(
        `You are not allowed to see the repository of ${resourceRef}`,
      );
    }

    const { client, project } = await this.getProject(entity);
    return new Repository({
      auditor,
      client,
      project,
      systemRef: resourceRef,
      userRef: credentials.principal.userEntityRef,
      can: {
        update: update && !project.archived,
        merge: merge && !project.archived,
      },
      getAuthor: () => this.getAuthor(credentials),
    });
  }

  private async getProject(entity: Entity) {
    const systemRef = stringifyEntityRef(entity);
    const path = entity.metadata.annotations?.[GITLAB_PROJECT_ANNOTATION];
    if (!path) {
      throw new NotFoundError(
        `${systemRef} has no ${GITLAB_PROJECT_ANNOTATION} annotation`,
      );
    }
    const config = this.getIntegration(entity);
    const client = new GitLabClient(config);

    const key = JSON.stringify([config.host, path, systemRef]);
    const cached = this.projects.get(key);
    if (cached && cached.expires > Date.now()) {
      return { client, project: await cached.project };
    }
    const project = loadProject(client, path, systemRef);
    this.projects.set(key, { expires: Date.now() + PROJECT_TTL_MS, project });
    // Problems are not kept, so a fix is visible right away.
    project.catch(() => this.projects.delete(key));
    return { client, project: await project };
  }

  private getIntegration(entity: Entity) {
    const { gitlab } = this.options.integrations;
    const host = entity.metadata.annotations?.[GITLAB_INSTANCE_ANNOTATION];
    if (host) {
      const integration = gitlab.byHost(host);
      if (!integration) {
        throw new InputError(`No GitLab integration is configured for ${host}`);
      }
      return integration.config;
    }
    // Backstage adds gitlab.com by itself, without a token.
    const usable = gitlab.list().filter(({ config }) => config.token);
    if (usable.length !== 1) {
      throw new InputError(
        `${
          usable.length
        } GitLab integrations have a token. Set ${GITLAB_INSTANCE_ANNOTATION} on ${stringifyEntityRef(
          entity,
        )} to the host to use`,
      );
    }
    return usable[0].config;
  }

  private async getAuthor(credentials: UserCredentials) {
    const { auth, catalog } = this.options;
    const ref = credentials.principal.userEntityRef;
    // Users may always act under their own name, even if they cannot see
    // User entities.
    const user = await catalog.getEntityByRef(ref, {
      credentials: await auth.getOwnServiceCredentials(),
    });
    const profile = user && isUserEntity(user) ? user.spec.profile : undefined;
    return {
      name: profile?.displayName || parseEntityRef(ref).name,
      email: profile?.email,
    };
  }
}

async function loadProject(
  client: GitLabClient,
  path: string,
  systemRef: string,
): Promise<Project> {
  const data = await client.json(
    `projects/${segment(path)}`,
    `project '${path}'`,
  );
  if (!data.default_branch) {
    throw new InputError(`GitLab project '${path}' has no commits yet`);
  }

  const response = await client.fetch(
    `projects/${data.id}/repository/files/${segment(
      GITLAB_REPO_CONFIG_PATH,
    )}/raw`,
    { query: { ref: data.default_branch } },
  );
  if (response.status === 404) {
    throw new NotAllowedError(
      `GitLab project '${path}' is not linked to ${systemRef}. Add ${GITLAB_REPO_CONFIG_PATH} to its default branch and list the system there`,
    );
  }
  if (!response.ok) {
    throw new InputError(
      `Could not read ${GITLAB_REPO_CONFIG_PATH} in GitLab project '${path}'`,
    );
  }
  if (!parseSystems(await response.text()).includes(systemRef)) {
    throw new NotAllowedError(
      `${GITLAB_REPO_CONFIG_PATH} in GitLab project '${path}' does not list ${systemRef}`,
    );
  }
  return {
    id: data.id,
    name: data.name,
    path: data.path_with_namespace,
    webUrl: data.web_url,
    defaultBranch: data.default_branch,
    archived: Boolean(data.archived),
  };
}

function parseSystems(content: string): string[] {
  let data: unknown;
  try {
    data = parseYaml(content);
  } catch (error) {
    throw new InputError(`${GITLAB_REPO_CONFIG_PATH} is not valid YAML`, error);
  }
  const result = gitlabRepoConfigSchema.safeParse(data);
  if (!result.success) {
    const issues = result.error.issues
      .map(issue => `${issue.path.join('.')}: ${issue.message}`)
      .join('; ');
    throw new InputError(`${GITLAB_REPO_CONFIG_PATH} is not valid: ${issues}`);
  }
  return result.data.systems.map(ref => {
    try {
      return stringifyEntityRef(parseEntityRef(ref, { defaultKind: 'System' }));
    } catch (error) {
      throw new InputError(
        `${GITLAB_REPO_CONFIG_PATH} has an invalid system '${ref}'`,
        error,
      );
    }
  });
}

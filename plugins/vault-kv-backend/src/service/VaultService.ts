import type {
  AuditorService,
  BackstageCredentials,
  BackstageUserPrincipal,
  LoggerService,
  PermissionsService,
} from '@backstage/backend-plugin-api';
import {
  type Entity,
  parseEntityRef,
  RELATION_HAS_PART,
  RELATION_OWNED_BY,
  stringifyEntityRef,
} from '@backstage/catalog-model';
import {
  NotAllowedError,
  NotFoundError,
  ServiceUnavailableError,
} from '@backstage/errors';
import type { CatalogService } from '@backstage/plugin-catalog-node';
import { AuthorizeResult } from '@backstage/plugin-permission-common';
import {
  VAULT_ENGINE_ANNOTATION,
  VAULT_PATH_ANNOTATION,
  vaultKvCreatePermission,
  vaultKvDeletePermission,
  vaultKvDestroyPermission,
  vaultKvReadPermission,
  vaultKvRevealPermission,
  vaultKvUpdatePermission,
  type VaultComponent,
} from '@internal/backstage-plugin-vault-kv-common';
import { toEngine, toFolder, type VaultConfig } from './config';
import { SecretStore } from './SecretStore';
import { VaultClient } from './VaultClient';

type Options = {
  auditor: AuditorService;
  catalog: CatalogService;
  logger: LoggerService;
  permissions: PermissionsService;
  config?: VaultConfig;
};

/**
 * The single place that decides which Vault folder belongs to a Component and
 * what a user may do there.
 */
export class VaultService {
  constructor(private readonly options: Options) {}

  /**
   * The Components of a System that have a folder in Vault, as far as the user
   * may see them in the catalog.
   */
  async listForSystem(
    systemRef: string,
    credentials: BackstageCredentials<BackstageUserPrincipal>,
  ): Promise<VaultComponent[]> {
    const { catalog } = this.options;
    const system = await catalog.getEntityByRef(systemRef, { credentials });
    if (!system || system.kind.toLocaleLowerCase('en-US') !== 'system') {
      throw new NotFoundError(`${systemRef} was not found`);
    }
    const entityRefs = (system.relations ?? [])
      .filter(relation => relation.type === RELATION_HAS_PART)
      .map(relation => relation.targetRef)
      .filter(ref => parseEntityRef(ref).kind === 'component');
    if (!entityRefs.length) return [];
    const { items } = await catalog.getEntitiesByRefs(
      { entityRefs },
      { credentials },
    );
    const components = await Promise.all(
      items
        .filter((item): item is Entity =>
          Boolean(item?.metadata.annotations?.[VAULT_PATH_ANNOTATION]),
        )
        .map(async (entity): Promise<VaultComponent> => {
          const entityRef = stringifyEntityRef(entity);
          const title = entity.metadata.title ?? entity.metadata.name;
          try {
            const { info } = await this.open(entityRef, credentials);
            return { entityRef, title, info };
          } catch (error) {
            return { entityRef, title, problem: (error as Error).message };
          }
        }),
    );
    return components.sort((a, b) => a.title.localeCompare(b.title));
  }

  /** Everything is checked for every request and nothing is cached. */
  async open(
    entityRef: string,
    credentials: BackstageCredentials<BackstageUserPrincipal>,
  ): Promise<SecretStore> {
    const { auditor, catalog, config, logger, permissions } = this.options;
    // The catalog only returns what the user is allowed to read.
    const entity = await catalog.getEntityByRef(entityRef, { credentials });
    if (!entity || entity.kind.toLocaleLowerCase('en-US') !== 'component') {
      throw new NotFoundError(`${entityRef} was not found`);
    }
    const resourceRef = stringifyEntityRef(entity);
    const [canRead, reveal, create, update, canDelete, destroy] = (
      await permissions.authorize(
        [
          { permission: vaultKvReadPermission, resourceRef },
          { permission: vaultKvRevealPermission, resourceRef },
          { permission: vaultKvCreatePermission, resourceRef },
          { permission: vaultKvUpdatePermission, resourceRef },
          { permission: vaultKvDeletePermission, resourceRef },
          { permission: vaultKvDestroyPermission, resourceRef },
        ],
        { credentials },
      )
    ).map(decision => decision.result === AuthorizeResult.ALLOW);
    if (!canRead) {
      throw new NotAllowedError(
        `You are not allowed to see the Vault secrets of ${resourceRef}`,
      );
    }
    if (!config) {
      throw new ServiceUnavailableError('Vault is not configured in Backstage');
    }

    const { engine, path } = getLocation(entity, config);
    return new SecretStore({
      auditor,
      client: new VaultClient(config, engine, logger),
      userRef: credentials.principal.userEntityRef,
      info: {
        entityRef: resourceRef,
        engine,
        path,
        can: { reveal, create, update, delete: canDelete, destroy },
      },
    });
  }
}

/**
 * Annotations are written by the teams themselves, so the folder also has to be
 * allowed for the owner of the Component in the config.
 */
function getLocation(entity: Entity, config: VaultConfig) {
  const entityRef = stringifyEntityRef(entity);
  const annotations = entity.metadata.annotations ?? {};
  if (!annotations[VAULT_PATH_ANNOTATION]) {
    throw new NotFoundError(
      `${entityRef} has no ${VAULT_PATH_ANNOTATION} annotation`,
    );
  }
  const path = toFolder(
    annotations[VAULT_PATH_ANNOTATION],
    `the ${VAULT_PATH_ANNOTATION} annotation`,
  );
  const engine = toEngine(
    annotations[VAULT_ENGINE_ANNOTATION] || config.secretEngine,
    `the ${VAULT_ENGINE_ANNOTATION} annotation`,
  );
  const owners = (entity.relations ?? [])
    .filter(relation => relation.type === RELATION_OWNED_BY)
    .map(relation => relation.targetRef.toLocaleLowerCase('en-US'));
  const isAllowed = config.allowedPaths.some(
    allowed =>
      engine === allowed.engine &&
      path.startsWith(allowed.path) &&
      allowed.owners.some(owner => owners.includes(owner)),
  );
  if (!isAllowed) {
    throw new NotAllowedError(
      `The owner of ${entityRef} may not use the Vault folder '${path}' in '${engine}'. An administrator can allow it with vault.allowedPaths in app-config`,
    );
  }
  return { engine, path };
}

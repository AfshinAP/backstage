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
  CONSUL_KV_PREFIX_ANNOTATION,
  consulKvCreatePermission,
  consulKvDeletePermission,
  consulKvReadPermission,
  consulKvUpdatePermission,
  type KvComponent,
} from '@internal/backstage-plugin-consul-kv-common';
import { type ConsulConfig, toFolder } from './config';
import { ConsulClient } from './ConsulClient';
import { KvStore } from './KvStore';

type Options = {
  auditor: AuditorService;
  catalog: CatalogService;
  logger: LoggerService;
  permissions: PermissionsService;
  consul?: ConsulConfig;
};

/**
 * The single place that decides which Consul folder belongs to a Component and
 * what a user may do there.
 */
export class KvService {
  constructor(private readonly options: Options) {}

  /**
   * The Components of a System that have a folder in Consul, as far as the user
   * may see them in the catalog.
   */
  async listForSystem(
    systemRef: string,
    credentials: BackstageCredentials<BackstageUserPrincipal>,
  ): Promise<KvComponent[]> {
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
          Boolean(item?.metadata.annotations?.[CONSUL_KV_PREFIX_ANNOTATION]),
        )
        .map(async (entity): Promise<KvComponent> => {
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
  ): Promise<KvStore> {
    const { auditor, catalog, consul, permissions } = this.options;
    // The catalog only returns what the user is allowed to read.
    const entity = await catalog.getEntityByRef(entityRef, { credentials });
    if (!entity || entity.kind.toLocaleLowerCase('en-US') !== 'component') {
      throw new NotFoundError(`${entityRef} was not found`);
    }
    const resourceRef = stringifyEntityRef(entity);
    const [canRead, canCreate, canUpdate, canDelete] = (
      await permissions.authorize(
        [
          { permission: consulKvReadPermission, resourceRef },
          { permission: consulKvCreatePermission, resourceRef },
          { permission: consulKvUpdatePermission, resourceRef },
          { permission: consulKvDeletePermission, resourceRef },
        ],
        { credentials },
      )
    ).map(decision => decision.result === AuthorizeResult.ALLOW);
    if (!canRead) {
      throw new NotAllowedError(
        `You are not allowed to see the Consul keys of ${resourceRef}`,
      );
    }
    if (!consul) {
      throw new ServiceUnavailableError(
        'Consul is not configured in Backstage',
      );
    }

    return new KvStore({
      auditor,
      client: new ConsulClient(consul, this.options.logger),
      entityRef: resourceRef,
      prefix: getPrefix(entity, consul),
      userRef: credentials.principal.userEntityRef,
      can: { create: canCreate, update: canUpdate, delete: canDelete },
    });
  }
}

/**
 * Annotations are written by the teams themselves, so the folder also has to be
 * allowed for the owner of the Component in the config.
 */
function getPrefix(entity: Entity, consul: ConsulConfig): string {
  const entityRef = stringifyEntityRef(entity);
  const annotation = entity.metadata.annotations?.[CONSUL_KV_PREFIX_ANNOTATION];
  if (!annotation) {
    throw new NotFoundError(
      `${entityRef} has no ${CONSUL_KV_PREFIX_ANNOTATION} annotation`,
    );
  }
  const prefix = toFolder(
    annotation,
    `the ${CONSUL_KV_PREFIX_ANNOTATION} annotation`,
  );
  const owners = (entity.relations ?? [])
    .filter(relation => relation.type === RELATION_OWNED_BY)
    .map(relation => relation.targetRef.toLocaleLowerCase('en-US'));
  const isAllowed = consul.allowedPrefixes.some(
    allowed =>
      prefix.startsWith(allowed.prefix) &&
      allowed.owners.some(owner => owners.includes(owner)),
  );
  if (!isAllowed) {
    throw new NotAllowedError(
      `The owner of ${entityRef} may not use the Consul folder '${prefix}'. An administrator can allow it with consul.allowedPrefixes in app-config`,
    );
  }
  return prefix;
}

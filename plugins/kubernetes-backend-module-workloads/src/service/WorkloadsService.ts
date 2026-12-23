import type { IncomingMessage } from 'node:http';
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
  ConflictError,
  NotAllowedError,
  NotFoundError,
  toError,
} from '@backstage/errors';
import type { CatalogService } from '@backstage/plugin-catalog-node';
import {
  type ClusterObjects,
  KUBERNETES_ANNOTATION,
  KUBERNETES_LABEL_SELECTOR_QUERY_ANNOTATION,
} from '@backstage/plugin-kubernetes-common';
import type { KubernetesObjectsProvider } from '@backstage/plugin-kubernetes-node';
import { AuthorizeResult } from '@backstage/plugin-permission-common';
import {
  type CliAccess,
  type CliLevel,
  type CliTarget,
  type ComponentWorkloads,
  type ExecTarget,
  type LogsRequest,
  type ObjectInfo,
  type ObjectsResponse,
  type ObjectTarget,
  type ObjectType,
  type ObjectYaml,
  type PodInfo,
  type RestartRequest,
  type SecretTarget,
  type SecretValuesResponse,
  WORKLOAD_TYPES,
  workloadsExecPermission,
  workloadsKubectlEditPermission,
  workloadsKubectlViewPermission,
  workloadsLogsPermission,
  workloadsObjectsPermission,
  workloadsReadPermission,
  workloadsRestartPermission,
  workloadsRevealPermission,
  type WorkloadsResponse,
} from '@internal/backstage-plugin-kubernetes-workloads-common';
import type { JsonObject } from '@backstage/types';
import type { WebSocket } from 'ws';
import type { CliSessions } from './CliSessions';
import type { ClusterClient } from './ClusterClient';
import type { WorkloadsConfig } from './config';
import {
  isSecret,
  type KubernetesObject,
  SECRETS,
  toSecretValues,
  toYaml,
} from './objects';
import { type FoundWorkload, toWorkloads } from './toWorkloads';

const NAMESPACE_ANNOTATION = 'backstage.io/kubernetes-namespace';
/** Components of a System that are looked up at the same time. */
const CONCURRENCY = 5;

export type UserCredentials = BackstageCredentials<BackstageUserPrincipal>;

type Options = {
  auditor: AuditorService;
  catalog: CatalogService;
  /** Undefined if kubectl and k9s are not set up. */
  cli?: CliSessions;
  clusters: ClusterClient;
  config: WorkloadsConfig;
  logger: LoggerService;
  objectsProvider: KubernetesObjectsProvider;
  permissions: PermissionsService;
};

type Action = keyof ComponentWorkloads['can'];
type Access = {
  entity: Entity;
  can: ComponentWorkloads['can'];
  /** Undefined without permission for kubectl and k9s. */
  cliLevel?: CliLevel;
};
/** `onEnd` has to be called when the terminal is closed. */
export type OpenTerminal = {
  shell: WebSocket;
  onEnd: (reason: string) => Promise<void>;
};

/** What users may do in addition to seeing workloads. */
const ACTIONS: Record<
  Action,
  { permission: typeof workloadsReadPermission; label: string }
> = {
  restart: {
    permission: workloadsRestartPermission,
    label: 'restart workloads',
  },
  exec: {
    permission: workloadsExecPermission,
    label: 'open a terminal in the pods',
  },
  logs: { permission: workloadsLogsPermission, label: 'read the logs' },
  objects: { permission: workloadsObjectsPermission, label: 'see the objects' },
  reveal: {
    permission: workloadsRevealPermission,
    label: 'see the values of Secrets',
  },
};
const ACTION_NAMES = Object.keys(ACTIONS) as Action[];
const CHECKED_PERMISSIONS = [
  workloadsReadPermission,
  workloadsKubectlViewPermission,
  workloadsKubectlEditPermission,
  ...ACTION_NAMES.map(name => ACTIONS[name].permission),
];
type PodTarget = { cluster: string; pod: string; container: string };
type Found = {
  workloads: FoundWorkload[];
  otherPods: PodInfo[];
  problems: string[];
};

const isKind = (entity: Entity, kind: string) =>
  entity.kind.toLocaleLowerCase('en-US') === kind;

const usesKubernetes = ({ metadata: { annotations } }: Entity) =>
  Boolean(
    annotations?.[KUBERNETES_ANNOTATION] ||
      annotations?.[KUBERNETES_LABEL_SELECTOR_QUERY_ANNOTATION],
  );

const notAllowed = (what: string, entity: Entity) =>
  new NotAllowedError(
    `You are not allowed to ${what} of ${stringifyEntityRef(entity)}`,
  );

const isSameType = (a: ObjectType, b: ObjectType) =>
  a.apiVersion === b.apiVersion && a.plural === b.plural;

const toResponse = (
  { entity, can }: Access,
  found: Found,
): ComponentWorkloads => ({
  entityRef: stringifyEntityRef(entity),
  title: entity.metadata.title ?? entity.metadata.name,
  can,
  workloads: found.workloads.map(
    ({ restartProblem: _, ...workload }) => workload,
  ),
  otherPods: found.otherPods,
  problems: found.problems,
});

const noContainer = (entity: Entity, target: PodTarget) =>
  new NotFoundError(
    `Container '${target.container}' of pod '${
      target.pod
    }' was not found for ${stringifyEntityRef(entity)}`,
  );

/**
 * The single place that decides which workloads belong to a Component and what
 * a user may do with them. Everything is checked for every request.
 */
export class WorkloadsService {
  constructor(private readonly options: Options) {}

  /** For a System, returns all of its Components that the user may see. */
  async list(
    entityRef: string,
    credentials: UserCredentials,
  ): Promise<WorkloadsResponse> {
    const entity = await this.getEntity(entityRef, credentials);
    const allowed = await this.getComponents(entity, credentials);
    if (isKind(entity, 'component')) {
      const [access] = allowed;
      const found = await this.find(entity, credentials);
      return {
        components: [toResponse(access, found)],
        cli: await this.getCliAccess(allowed, credentials),
      };
    }

    const components = await mapLimited(allowed, async access => {
      // One Component with a problem must not hide the others.
      const found = await this.find(access.entity, credentials).catch(
        (error): Found => ({
          workloads: [],
          otherPods: [],
          problems: [toError(error).message],
        }),
      );
      return toResponse(access, found);
    });
    return {
      components: components.sort((a, b) => a.title.localeCompare(b.title)),
      cli: await this.getCliAccess(allowed, credentials),
    };
  }

  async restart(
    entityRef: string,
    request: RestartRequest,
    credentials: UserCredentials,
  ): Promise<void> {
    const entity = await this.open(entityRef, 'restart', credentials);
    const { workloads } = await this.find(entity, credentials);
    const workload = workloads.find(
      w =>
        w.cluster === request.cluster &&
        w.kind === request.kind &&
        w.name === request.name,
    );
    const label = `${request.kind} '${request.name}'`;
    if (!workload) {
      throw new NotFoundError(`${label} was not found for ${entityRef}`);
    }
    if (workload.restartProblem) {
      throw new ConflictError(
        `${label} cannot be restarted: ${workload.restartProblem}`,
      );
    }
    await this.audited(
      {
        eventId: 'workload-restart',
        severityLevel: 'medium',
        meta: {
          user: credentials.principal.userEntityRef,
          component: stringifyEntityRef(entity),
          cluster: workload.cluster,
          namespace: workload.namespace,
          kind: workload.kind,
          name: workload.name,
        },
      },
      () => this.options.clusters.restart(workload, credentials),
    );
  }

  /** Opens a shell in a pod of the Component. */
  async openShell(
    target: ExecTarget,
    credentials: UserCredentials,
  ): Promise<OpenTerminal> {
    const { clusters } = this.options;
    const entity = await this.open(target.entityRef, 'exec', credentials);
    const pod = await this.findPod(entity, target, credentials);
    const container = pod.containers.find(c => c.name === target.container);
    if (!container) throw noContainer(entity, target);
    if (!container.isRunning) {
      throw new ConflictError(`Container '${container.name}' is not running`);
    }
    const meta = {
      user: credentials.principal.userEntityRef,
      component: stringifyEntityRef(entity),
      cluster: pod.cluster,
      namespace: pod.namespace,
      pod: pod.name,
      container: container.name,
    };
    const shell = await this.audited(
      { eventId: 'pod-exec-start', severityLevel: 'high', meta },
      () =>
        clusters.openShell(
          { ...pod, pod: pod.name, container: container.name },
          credentials,
        ),
    );
    return { shell, onEnd: this.auditedEnd('pod-exec-end', meta) };
  }

  /** Opens kubectl or k9s, limited to the namespaces of the entity. */
  async openCli(
    target: CliTarget,
    credentials: UserCredentials,
  ): Promise<OpenTerminal> {
    const { cli } = this.options;
    if (!cli) throw new NotFoundError('kubectl and k9s are not set up');
    const entity = await this.getEntity(target.entityRef, credentials);
    const components = await this.getComponents(entity, credentials);
    const access = (await this.getCliAccess(components, credentials)).find(
      ({ cluster }) => cluster === target.cluster,
    );
    if (!access) {
      throw notAllowed(
        `use ${target.tool} in cluster '${target.cluster}' for the namespaces`,
        entity,
      );
    }
    const user = credentials.principal.userEntityRef;
    const meta = {
      user,
      entity: stringifyEntityRef(entity),
      tool: target.tool,
      ...access,
    };
    const session = await this.audited(
      { eventId: 'kubectl-session-start', severityLevel: 'high', meta },
      () => cli.start({ ...access, tool: target.tool, user }),
    );
    const recordEnd = this.auditedEnd('kubectl-session-end', meta);
    return {
      shell: session.shell,
      onEnd: async reason => {
        await Promise.all([session.stop(), recordEnd(reason)]);
      },
    };
  }

  private auditedEnd(eventId: string, meta: JsonObject) {
    const startedAt = Date.now();
    return async (reason: string) => {
      const seconds = Math.round((Date.now() - startedAt) / 1000);
      const end = await this.options.auditor.createEvent({
        eventId,
        severityLevel: 'high',
        meta: { ...meta, reason, seconds },
      });
      await end.success();
    };
  }

  /** Resolves when the cluster starts to answer. Abort to stop following. */
  async openLogs(
    entityRef: string,
    request: LogsRequest,
    credentials: UserCredentials,
    signal: AbortSignal,
  ): Promise<IncomingMessage> {
    const entity = await this.open(entityRef, 'logs', credentials);
    const { cluster, namespace, name, initContainers, containers } =
      await this.findPod(entity, request, credentials);
    const container = [...initContainers, ...containers].find(
      c => c.name === request.container,
    );
    if (!container) throw noContainer(entity, request);
    return this.audited(
      {
        eventId: 'pod-logs-read',
        severityLevel: 'low',
        meta: {
          user: credentials.principal.userEntityRef,
          component: stringifyEntityRef(entity),
          cluster,
          namespace,
          pod: name,
          container: container.name,
          previous: request.previous,
        },
      },
      () =>
        this.options.clusters.openLogs(
          {
            cluster,
            namespace,
            pod: name,
            container: container.name,
            previous: request.previous,
            follow: request.follow,
          },
          credentials,
          signal,
        ),
    );
  }

  /** The objects that are not shown as workloads or pods. */
  async listObjects(
    entityRef: string,
    credentials: UserCredentials,
  ): Promise<ObjectsResponse> {
    const entity = await this.open(entityRef, 'objects', credentials);
    this.getLocation(entity);
    const results = await mapLimited(this.options.config.objectTypes, type =>
      this.findObjects(entity, type, credentials),
    );
    return {
      objects: results
        .flatMap(result => result.objects)
        .map(({ info }) => info)
        .sort(
          (a, b) =>
            a.kind.localeCompare(b.kind) ||
            a.name.localeCompare(b.name) ||
            a.cluster.localeCompare(b.cluster),
        ),
      problems: [...new Set(results.flatMap(result => result.problems))],
    };
  }

  async getYaml(
    entityRef: string,
    target: ObjectTarget,
    credentials: UserCredentials,
  ): Promise<ObjectYaml> {
    const entity = await this.open(entityRef, 'objects', credentials);
    const { object } = await this.findObject(entity, target, credentials);
    return { yaml: toYaml(object) };
  }

  async revealSecret(
    entityRef: string,
    target: SecretTarget,
    credentials: UserCredentials,
  ): Promise<SecretValuesResponse> {
    const entity = await this.open(entityRef, 'reveal', credentials);
    const { info, namespace } = await this.findObject(
      entity,
      { ...SECRETS, cluster: target.cluster, name: target.name },
      credentials,
    );
    const secret = { cluster: info.cluster, namespace, name: info.name };
    const data = await this.audited(
      {
        eventId: 'secret-reveal',
        severityLevel: 'high',
        meta: {
          user: credentials.principal.userEntityRef,
          component: stringifyEntityRef(entity),
          ...secret,
        },
      },
      () => this.options.clusters.getSecret(secret, credentials),
    );
    return { values: toSecretValues(data) };
  }

  private async audited<T>(
    options: Parameters<AuditorService['createEvent']>[0],
    run: () => Promise<T>,
  ): Promise<T> {
    const event = await this.options.auditor.createEvent(options);
    let result: T;
    try {
      result = await run();
    } catch (error) {
      await event.fail({ error: toError(error) });
      throw error;
    }
    await event.success();
    return result;
  }

  private async findPod(
    entity: Entity,
    target: PodTarget,
    credentials: UserCredentials,
  ): Promise<PodInfo> {
    const { workloads, otherPods } = await this.find(entity, credentials);
    const pod = [...workloads.flatMap(w => w.pods), ...otherPods].find(
      p => p.cluster === target.cluster && p.name === target.pod,
    );
    if (!pod) throw noContainer(entity, target);
    return pod;
  }

  private async findObject(
    entity: Entity,
    target: ObjectTarget,
    credentials: UserCredentials,
  ) {
    const type = [
      ...this.options.config.objectTypes,
      ...Object.values(WORKLOAD_TYPES),
    ].find(t => isSameType(t, target));
    if (!type) {
      throw new NotFoundError(
        `Objects of the type ${target.apiVersion} ${target.plural} are not shown in Backstage`,
      );
    }
    const { objects, problems } = await this.findObjects(
      entity,
      type,
      credentials,
    );
    const found = objects.find(
      ({ info }) =>
        info.cluster === target.cluster && info.name === target.name,
    );
    if (!found) {
      throw new NotFoundError(
        [
          `'${target.name}' (${
            type.plural
          }) was not found for ${stringifyEntityRef(entity)}`,
          ...problems,
        ].join('. '),
      );
    }
    return found;
  }

  /** One type at a time, because the answer does not tell them apart. */
  private async findObjects(
    entity: Entity,
    type: ObjectType,
    credentials: UserCredentials,
  ) {
    const { namespace, allowsCluster } = this.getLocation(entity);
    const [version, group = ''] = type.apiVersion.split('/').reverse();
    const { items } =
      await this.options.objectsProvider.getCustomResourcesByEntity(
        {
          entity,
          auth: {},
          customResources: [
            {
              group,
              apiVersion: version,
              plural: type.plural,
            },
          ],
        },
        { credentials },
      );
    const clusters = items.filter(item => allowsCluster(item.cluster.name));
    return {
      problems: clusters.filter(item => item.errors.length).map(toProblem),
      objects: clusters.flatMap(({ cluster, resources }) =>
        resources
          .filter(response => response.type === 'customresources')
          .flatMap(response => response.resources as KubernetesObject[])
          // Whatever the cluster has answered
          .filter(({ metadata }) => metadata?.namespace === namespace)
          .map(item => {
            const object: KubernetesObject = {
              ...item,
              apiVersion: type.apiVersion,
              kind: isSecret(type) ? 'Secret' : item.kind,
            };
            const info: ObjectInfo = {
              ...type,
              cluster: cluster.name,
              kind: object.kind ?? type.plural,
              name: item.metadata?.name ?? '',
              createdAt: item.metadata?.creationTimestamp,
            };
            return { info, namespace, object };
          }),
      ),
    };
  }

  private async open(
    entityRef: string,
    action: Action,
    credentials: UserCredentials,
  ): Promise<Entity> {
    const entity = await this.getEntity(entityRef, credentials);
    if (!isKind(entity, 'component')) {
      throw new NotFoundError(`${entityRef} is not a Component`);
    }
    const [access] = await this.authorize([entity], credentials);
    if (!access?.can[action]) {
      throw notAllowed(ACTIONS[action].label, entity);
    }
    return entity;
  }

  private async getEntity(entityRef: string, credentials: UserCredentials) {
    // The catalog only returns what the user is allowed to read.
    const entity = await this.options.catalog.getEntityByRef(entityRef, {
      credentials,
    });
    if (!entity) throw new NotFoundError(`${entityRef} was not found`);
    return entity;
  }

  /** The Component itself, or those of a System that the user may see. */
  private async getComponents(
    entity: Entity,
    credentials: UserCredentials,
  ): Promise<Access[]> {
    if (isKind(entity, 'component')) {
      const allowed = await this.authorize([entity], credentials);
      if (!allowed.length) throw notAllowed('see the workloads', entity);
      return allowed;
    }
    const refs = (entity.relations ?? [])
      .filter(relation => relation.type === RELATION_HAS_PART)
      .map(relation => relation.targetRef)
      .filter(ref => parseEntityRef(ref).kind === 'component');
    if (!refs.length) return [];
    const { items } = await this.options.catalog.getEntitiesByRefs(
      { entityRefs: refs },
      { credentials },
    );
    return this.authorize(
      items.filter(
        (item): item is Entity => Boolean(item) && usesKubernetes(item!),
      ),
      credentials,
    );
  }

  /** Kubernetes only knows roles for namespaces, not for single Components. */
  private async getCliAccess(
    components: Access[],
    credentials: UserCredentials,
  ): Promise<CliAccess[]> {
    const { cli, clusters, config } = this.options;
    const usable = components.flatMap(({ entity, cliLevel: level }) => {
      if (!level) return [];
      try {
        return [{ ...this.getLocation(entity), level }];
      } catch {
        // Not allowed or not annotated, which is shown with the workloads
        return [];
      }
    });
    if (!cli || !usable.length) return [];
    const names = await clusters.getClusterNames(credentials);
    return names
      .filter(name => config.cli?.clusters?.includes(name) ?? true)
      .map(cluster => {
        const levels = new Map<string, CliLevel>();
        for (const { namespace, level, allowsCluster } of usable) {
          if (allowsCluster(cluster) && levels.get(namespace) !== 'edit') {
            levels.set(namespace, level);
          }
        }
        const namespaces = [...levels]
          .map(([namespace, level]) => ({ namespace, level }))
          .sort((a, b) => a.namespace.localeCompare(b.namespace));
        return { cluster, namespaces };
      })
      .filter(({ namespaces }) => namespaces.length > 0);
  }

  /** Leaves out entities whose workloads the user may not see. */
  private async authorize(
    entities: Entity[],
    credentials: UserCredentials,
  ): Promise<Access[]> {
    if (!entities.length) return [];
    const decisions = await this.options.permissions.authorize(
      entities.flatMap(entity => {
        const resourceRef = stringifyEntityRef(entity);
        return CHECKED_PERMISSIONS.map(permission => ({
          permission,
          resourceRef,
        }));
      }),
      { credentials },
    );
    return entities.flatMap((entity, index) => {
      const size = CHECKED_PERMISSIONS.length;
      const [canRead, canKubectlView, canKubectlEdit, ...allowed] = decisions
        .slice(index * size, (index + 1) * size)
        .map(decision => decision.result === AuthorizeResult.ALLOW);
      if (!canRead) return [];
      const can = Object.fromEntries(
        ACTION_NAMES.map((name, i) => [name, allowed[i]]),
      ) as Access['can'];
      let cliLevel: CliLevel | undefined;
      if (canKubectlEdit) cliLevel = 'edit';
      else if (canKubectlView) cliLevel = 'view';
      return [
        {
          entity,
          can: { ...can, reveal: can.reveal && can.objects },
          cliLevel,
        },
      ];
    });
  }

  private async find(
    entity: Entity,
    credentials: UserCredentials,
  ): Promise<Found> {
    const { logger, objectsProvider } = this.options;
    const { namespace, allowsCluster } = this.getLocation(entity);
    const { items } = await objectsProvider.getKubernetesObjectsByEntity(
      { entity, auth: {} },
      { credentials },
    );
    const found: Found = { workloads: [], otherPods: [], problems: [] };
    for (const item of items.filter(i => allowsCluster(i.cluster.name))) {
      const { workloads, otherPods } = toWorkloads(item, namespace);
      found.workloads.push(...workloads);
      found.otherPods.push(...otherPods);
      if (item.errors.length) {
        logger.warn(
          `Could not read everything from cluster '${item.cluster.name}'`,
          { errors: JSON.stringify(item.errors) },
        );
        found.problems.push(toProblem(item));
      }
    }
    return found;
  }

  /**
   * Annotations are written by the teams themselves, so the namespace also has
   * to be allowed for the owner of the Component in the config.
   */
  private getLocation(entity: Entity) {
    const entityRef = stringifyEntityRef(entity);
    if (!usesKubernetes(entity)) {
      throw new NotFoundError(
        `${entityRef} has no ${KUBERNETES_ANNOTATION} annotation`,
      );
    }
    const namespace = entity.metadata.annotations?.[NAMESPACE_ANNOTATION];
    if (!namespace) {
      throw new NotFoundError(
        `${entityRef} has no ${NAMESPACE_ANNOTATION} annotation`,
      );
    }
    const owners = (entity.relations ?? [])
      .filter(relation => relation.type === RELATION_OWNED_BY)
      .map(relation => relation.targetRef.toLocaleLowerCase('en-US'));
    const allowed = this.options.config.allowedNamespaces.filter(
      entry =>
        entry.namespace === namespace &&
        entry.owners.some(owner => owners.includes(owner)),
    );
    if (!allowed.length) {
      throw new NotAllowedError(
        `The owner of ${entityRef} may not use the namespace '${namespace}'. An administrator can allow it with kubernetesWorkloads.allowedNamespaces in app-config`,
      );
    }
    return {
      namespace,
      allowsCluster: (name: string) =>
        allowed.some(entry => !entry.cluster || entry.cluster === name),
    };
  }
}

function toProblem({ cluster, errors }: ClusterObjects): string {
  const reasons = errors.map(error =>
    'message' in error
      ? error.message
      : `${error.resourcePath ?? 'a resource'} (${
          error.statusCode ?? error.errorType
        })`,
  );
  return `Cluster '${cluster.name}' did not return: ${[
    ...new Set(reasons),
  ].join(', ')}`;
}

async function mapLimited<T, R>(
  items: T[],
  run: (item: T) => Promise<R>,
): Promise<R[]> {
  const results: R[] = [];
  const queue = items.entries();
  const worker = async () => {
    for (const [index, item] of queue) results[index] = await run(item);
  };
  await Promise.all(Array.from({ length: CONCURRENCY }, worker));
  return results;
}

import type {
  ClusterObjects,
  FetchResponse,
} from '@backstage/plugin-kubernetes-common';
import type {
  ContainerInfo,
  PodInfo,
  PodState,
  RolloutState,
  Workload,
  WorkloadKind,
} from '@internal/backstage-plugin-kubernetes-workloads-common';
import type {
  V1Container,
  V1ContainerStatus,
  V1DaemonSet,
  V1Deployment,
  V1ObjectMeta,
  V1Pod,
  V1ReplicaSet,
  V1StatefulSet,
} from '@kubernetes/client-node';

const REVISION = 'deployment.kubernetes.io/revision';
const REVISION_HASH = 'controller-revision-hash';
const DAEMON_GENERATION = 'deprecated.daemonset.template.generation';

/** A workload together with what is needed to check a restart. */
export type FoundWorkload = Workload & {
  /** Why a restart would not replace the pods. */
  restartProblem?: string;
};

type Draft = {
  kind: WorkloadKind;
  metadata?: V1ObjectMeta;
  desired: number;
  ready: number;
  updated: number;
  rollout: RolloutState;
  restartProblem?: string;
  pods: V1Pod[];
  isOutdated: (pod: V1Pod) => boolean;
};

const ON_DELETE =
  "its update strategy is 'OnDelete', so its pods are only replaced when they are deleted";

const byAge = (a: PodInfo, b: PodInfo) =>
  (a.createdAt ?? '').localeCompare(b.createdAt ?? '') ||
  a.name.localeCompare(b.name);

/** False right after a change, when the status is still the one from before. */
const isObserved = (item: {
  metadata?: V1ObjectMeta;
  status?: { observedGeneration?: number };
}) =>
  (item.status?.observedGeneration ?? 0) >= (item.metadata?.generation ?? 0);

/**
 * Only returns what is in the namespace, whatever the cluster has answered.
 */
export function toWorkloads(
  { cluster, resources }: ClusterObjects,
  namespace: string,
): { workloads: FoundWorkload[]; otherPods: PodInfo[] } {
  const get = <T extends { metadata?: V1ObjectMeta }>(
    type: FetchResponse['type'],
  ) =>
    resources
      .filter(response => response.type === type)
      .flatMap(response => response.resources as T[])
      .filter(item => item.metadata?.namespace === namespace);

  const pods = get<V1Pod>('pods');
  const replicaSets = get<V1ReplicaSet>('replicasets');
  const ownedBy = (uid?: string) => (item: { metadata?: V1ObjectMeta }) =>
    Boolean(uid) &&
    Boolean(item.metadata?.ownerReferences?.some(ref => ref.uid === uid));

  const drafts: Draft[] = [
    ...get<V1Deployment>('deployments').map((item): Draft => {
      const sets = replicaSets.filter(ownedBy(item.metadata?.uid));
      const revision = item.metadata?.annotations?.[REVISION];
      const current = sets.find(
        set => set.metadata?.annotations?.[REVISION] === revision,
      );
      const isCurrent = ownedBy(current?.metadata?.uid);
      return {
        kind: 'Deployment',
        metadata: item.metadata,
        desired: item.spec?.replicas ?? 1,
        ready: item.status?.readyReplicas ?? 0,
        updated: item.status?.updatedReplicas ?? 0,
        rollout: deploymentRollout(item),
        restartProblem: item.spec?.paused
          ? 'its rollouts are paused'
          : undefined,
        pods: pods.filter(pod =>
          sets.some(set => ownedBy(set.metadata?.uid)(pod)),
        ),
        isOutdated: pod => Boolean(current) && !isCurrent(pod),
      };
    }),
    ...get<V1StatefulSet>('statefulsets').map((item): Draft => {
      const { status } = item;
      const desired = item.spec?.replicas ?? 1;
      const updated = status?.updatedReplicas ?? 0;
      const partition =
        item.spec?.updateStrategy?.rollingUpdate?.partition ?? 0;
      const onDelete = item.spec?.updateStrategy?.type === 'OnDelete';
      const isProgressing =
        !onDelete &&
        (!isObserved(item) ||
          (status?.currentRevision !== status?.updateRevision &&
            updated < desired - partition));
      return {
        kind: 'StatefulSet',
        metadata: item.metadata,
        desired,
        ready: status?.readyReplicas ?? 0,
        updated,
        rollout: isProgressing ? 'progressing' : 'complete',
        restartProblem: onDelete ? ON_DELETE : undefined,
        pods: pods.filter(ownedBy(item.metadata?.uid)),
        isOutdated: pod =>
          Boolean(status?.updateRevision) &&
          pod.metadata?.labels?.[REVISION_HASH] !== status?.updateRevision,
      };
    }),
    ...get<V1DaemonSet>('daemonsets').map((item): Draft => {
      const { status } = item;
      const desired = status?.desiredNumberScheduled ?? 0;
      const updated = status?.updatedNumberScheduled ?? 0;
      const onDelete = item.spec?.updateStrategy?.type === 'OnDelete';
      const generation = item.metadata?.annotations?.[DAEMON_GENERATION];
      const isProgressing =
        !onDelete && (!isObserved(item) || updated < desired);
      return {
        kind: 'DaemonSet',
        metadata: item.metadata,
        desired,
        ready: status?.numberReady ?? 0,
        updated,
        rollout: isProgressing ? 'progressing' : 'complete',
        restartProblem: onDelete ? ON_DELETE : undefined,
        pods: pods.filter(ownedBy(item.metadata?.uid)),
        isOutdated: pod => {
          const own = pod.metadata?.labels?.['pod-template-generation'];
          return Boolean(generation && own) && own !== generation;
        },
      };
    }),
  ];

  const toInfo = (pod: V1Pod, isOutdated: boolean) =>
    toPodInfo(pod, cluster.name, namespace, isOutdated);
  const claimed = new Set(drafts.flatMap(draft => draft.pods));
  return {
    workloads: drafts
      .map(({ metadata, isOutdated, pods: own, ...draft }) => ({
        ...draft,
        cluster: cluster.name,
        namespace,
        name: metadata?.name ?? '',
        pods: own.map(pod => toInfo(pod, isOutdated(pod))).sort(byAge),
      }))
      .sort((a, b) => a.name.localeCompare(b.name)),
    otherPods: pods
      .filter(pod => !claimed.has(pod))
      .map(pod => toInfo(pod, false))
      .sort(byAge),
  };
}

function deploymentRollout(item: V1Deployment): RolloutState {
  const { spec, status } = item;
  if (spec?.paused) return 'complete';
  if (!isObserved(item)) return 'progressing';
  const progress = status?.conditions?.find(c => c.type === 'Progressing');
  const updated = status?.updatedReplicas ?? 0;
  const isComplete =
    updated >= (spec?.replicas ?? 1) &&
    (status?.replicas ?? 0) <= updated &&
    // Later on, a pod that is not available is a failure and not a rollout.
    ((status?.availableReplicas ?? 0) >= updated ||
      progress?.reason === 'NewReplicaSetAvailable');
  if (isComplete) return 'complete';
  return progress?.status === 'False' ? 'stuck' : 'progressing';
}

function toPodInfo(
  pod: V1Pod,
  cluster: string,
  namespace: string,
  isOutdated: boolean,
): PodInfo {
  return {
    cluster,
    namespace,
    name: pod.metadata?.name ?? '',
    ...podState(pod),
    isOutdated,
    // The core plugin passes the JSON on, so this is not a Date.
    createdAt: pod.metadata?.creationTimestamp as string | undefined,
    node: pod.spec?.nodeName,
    initContainers: toContainers(
      pod.spec?.initContainers,
      pod.status?.initContainerStatuses,
    ),
    containers: toContainers(
      pod.spec?.containers,
      pod.status?.containerStatuses,
    ),
  };
}

function toContainers(
  containers: V1Container[] = [],
  statuses: V1ContainerStatus[] = [],
): ContainerInfo[] {
  return containers.map(({ name, image }) => {
    const status = statuses.find(s => s.name === name);
    return {
      name,
      image: image ?? '',
      status: containerStatus(status),
      isRunning: Boolean(status?.state?.running),
      isReady: status?.ready ?? false,
      restarts: status?.restartCount ?? 0,
    };
  });
}

function containerStatus(status?: V1ContainerStatus): string {
  const { running, waiting, terminated } = status?.state ?? {};
  if (running) return 'Running';
  return waiting?.reason || terminated?.reason || 'Waiting';
}

/** Reasons to wait that are part of a normal start. */
const STARTING = ['ContainerCreating', 'PodInitializing'];

function podState({ metadata, status }: V1Pod): {
  state: PodState;
  reason?: string;
} {
  if (metadata?.deletionTimestamp) return { state: 'terminating' };
  if (status?.phase === 'Succeeded') return { state: 'completed' };
  if (status?.phase === 'Failed') {
    return { state: 'failing', reason: status.reason || 'Failed' };
  }
  const containers = status?.containerStatuses ?? [];
  for (const { state } of [
    ...(status?.initContainerStatuses ?? []),
    ...containers,
  ]) {
    const waiting = state?.waiting?.reason;
    if (waiting && !STARTING.includes(waiting)) {
      return { state: 'failing', reason: waiting };
    }
    if (state?.terminated?.exitCode) {
      return { state: 'failing', reason: state.terminated.reason || 'Error' };
    }
  }
  const unscheduled = status?.conditions?.find(
    c => c.type === 'PodScheduled' && c.status === 'False',
  );
  if (unscheduled) {
    return { state: 'failing', reason: unscheduled.reason || 'Unschedulable' };
  }
  if (status?.phase === 'Running') {
    // Containers that are done do not become ready again.
    return containers.every(c => c.ready || c.state?.terminated)
      ? { state: 'running' }
      : { state: 'starting', reason: 'Not ready' };
  }
  return { state: 'starting' };
}

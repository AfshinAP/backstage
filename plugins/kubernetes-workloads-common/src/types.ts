export const WORKLOAD_KINDS = [
  'Deployment',
  'StatefulSet',
  'DaemonSet',
] as const;
export type WorkloadKind = (typeof WORKLOAD_KINDS)[number];

/** A type of Kubernetes objects, such as `networking.k8s.io/v1` `ingresses`. */
export type ObjectType = { apiVersion: string; plural: string };

/** The types that are shown with their own shapes and cards. */
export const WORKLOAD_TYPES: Record<WorkloadKind | 'Pod', ObjectType> = {
  Pod: { apiVersion: 'v1', plural: 'pods' },
  Deployment: { apiVersion: 'apps/v1', plural: 'deployments' },
  StatefulSet: { apiVersion: 'apps/v1', plural: 'statefulsets' },
  DaemonSet: { apiVersion: 'apps/v1', plural: 'daemonsets' },
};

export type PodState =
  | 'running'
  | 'starting'
  | 'failing'
  | 'terminating'
  | 'completed';

export type ContainerInfo = {
  name: string;
  image: string;
  /** For example `Running` or `CrashLoopBackOff`. */
  status: string;
  isRunning: boolean;
  isReady: boolean;
  restarts: number;
};

export type PodInfo = {
  cluster: string;
  namespace: string;
  name: string;
  state: PodState;
  /** Why the pod is not running, for example `ImagePullBackOff`. */
  reason?: string;
  /** Made from an earlier version of the workload, so about to be replaced. */
  isOutdated: boolean;
  createdAt?: string;
  node?: string;
  /** Run one after the other before the others start. */
  initContainers: ContainerInfo[];
  containers: ContainerInfo[];
};

export type RolloutState = 'complete' | 'progressing' | 'stuck';

export type Workload = {
  cluster: string;
  namespace: string;
  kind: WorkloadKind;
  name: string;
  /** The number of pods there should be. */
  desired: number;
  ready: number;
  /** The number of pods that are made from the latest version. */
  updated: number;
  rollout: RolloutState;
  pods: PodInfo[];
};

export type ComponentWorkloads = {
  entityRef: string;
  title: string;
  can: {
    restart: boolean;
    exec: boolean;
    logs: boolean;
    objects: boolean;
    reveal: boolean;
  };
  workloads: Workload[];
  /** Pods that belong to none of the workloads, such as those of jobs. */
  otherPods: PodInfo[];
  /** Why some or all workloads are missing. */
  problems: string[];
};

export const CLI_TOOLS = ['kubectl', 'k9s'] as const;
export type CliTool = (typeof CLI_TOOLS)[number];

/** `view` cannot change anything or see Secrets, `edit` can do both. */
export type CliLevel = 'view' | 'edit';

/** What kubectl and k9s can reach in one cluster. */
export type CliAccess = {
  cluster: string;
  namespaces: { namespace: string; level: CliLevel }[];
};

export type WorkloadsResponse = {
  components: ComponentWorkloads[];
  /** Empty if the user may not use kubectl and k9s, or if they are not set up. */
  cli: CliAccess[];
};

export type RestartRequest = {
  cluster: string;
  kind: WorkloadKind;
  name: string;
};

export type ExecTarget = {
  /** The Component that the pod belongs to. */
  entityRef: string;
  cluster: string;
  pod: string;
  container: string;
};

export type CliTarget = {
  /** A Component, or a System for the namespaces of all its Components. */
  entityRef: string;
  cluster: string;
  tool: CliTool;
};

export type LogsRequest = {
  cluster: string;
  pod: string;
  container: string;
  /** The logs from before the last restart of the container. */
  previous: boolean;
  /** Keeps sending new lines. */
  follow: boolean;
};

/** One object in a cluster, in the namespace of its Component. */
export type ObjectTarget = ObjectType & { cluster: string; name: string };

export type ObjectInfo = ObjectTarget & { kind: string; createdAt?: string };

export type ObjectsResponse = {
  objects: ObjectInfo[];
  /** Why some objects may be missing. */
  problems: string[];
};

export type ObjectYaml = { yaml: string };

export type SecretTarget = { cluster: string; name: string };

export type SecretValue = {
  key: string;
  /** Undefined if it is not text. */
  value?: string;
  bytes: number;
};

export type SecretValuesResponse = { values: SecretValue[] };

/**
 * Text messages of a terminal connection. Binary messages are what is typed
 * and shown.
 */
export type ExecClientMessage = { type: 'resize'; cols: number; rows: number };
export type ExecServerMessage =
  | { type: 'ready' }
  | { type: 'end'; message: string; isError: boolean };

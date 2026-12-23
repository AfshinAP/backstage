import { createHash, randomBytes } from 'node:crypto';
import type {
  AuthService,
  BackstageCredentials,
  LoggerService,
} from '@backstage/backend-plugin-api';
import {
  ConflictError,
  ForwardedError,
  isError,
  ServiceUnavailableError,
} from '@backstage/errors';
import type {
  CliAccess,
  CliLevel,
  CliTool,
} from '@internal/backstage-plugin-kubernetes-workloads-common';
import { stringify } from 'yaml';
import type { WebSocket } from 'ws';
import type { ClusterClient } from './ClusterClient';
import type { CliConfig } from './config';

const POLL_MS = 500;
/** Includes the time for pulling the image. */
const START_TIMEOUT_MS = 90_000;
/** Kubernetes refuses tokens that are valid for less. */
const MIN_TOKEN_SECONDS = 600;
const CONTAINER = 'terminal';
const HOME = '/home/terminal';
const APP_LABEL = 'app.kubernetes.io/managed-by=backstage-terminals';
const USER_LABEL = 'backstage.io/terminal-user';
/** Leaves out the content, so that no kubeconfig is sent. */
const ONLY_METADATA =
  'application/json;as=PartialObjectMetadataList;g=meta.k8s.io;v=v1';
/** The pod will not start by itself after these. */
const FATAL_REASONS = [
  'CreateContainerConfigError',
  'CreateContainerError',
  'ErrImagePull',
  'ImagePullBackOff',
  'InvalidImageName',
  'RunContainerError',
];

// Contexts can only be switched in a kubeconfig that can be written.
const PREPARE =
  'export TERM=xterm-256color; umask 077; mkdir -p "$HOME/.kube" && cp /session/config "$HOME/.kube/config" || exit 1';
/** Fixed, so that the browser cannot choose what is executed. */
const COMMANDS: Record<CliTool, (isReadOnly: boolean) => string> = {
  // Having only kubectl on the PATH is a convenience, not a boundary. What
  // counts is that the pod has nothing but the tokens of its user.
  kubectl: () =>
    `${PREPARE}; mkdir -p "$HOME/bin" && ln -sf "$(command -v kubectl)" "$HOME/bin/kubectl"; export PATH="$HOME/bin" PS1='$ '; echo "$TERMINAL_INFO"; exec /bin/sh`,
  k9s: isReadOnly => `${PREPARE}; exec k9s${isReadOnly ? ' --readonly' : ''}`,
};

type Metadata = { name: string; uid: string; creationTimestamp: string };
type Location = { cluster: string; name: string };
type PodStatus = {
  status?: {
    phase?: string;
    reason?: string;
    containerStatuses?: {
      state?: { running?: object; waiting?: { reason?: string } };
    }[];
  };
};

const serviceAccountOf = (namespace: string, level: CliLevel) =>
  `${namespace}-${level}`;

const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

/**
 * Runs kubectl and k9s in pods of their own. In the backend, they could read
 * the files and secrets of Backstage.
 *
 * Each session has a Secret and a pod with the same name. The tokens in the
 * Secret are bound to it, so they are invalid as soon as it is deleted.
 */
export class CliSessions {
  private readonly active = new Map<string, Location>();

  constructor(
    private readonly options: {
      auth: AuthService;
      clusters: ClusterClient;
      config: CliConfig;
      logger: LoggerService;
      maxDurationMs: number;
    },
  ) {}

  /** `stop` has to be called when the shell is closed. It does not fail. */
  async start(
    request: CliAccess & { tool: CliTool; user: string },
  ): Promise<{ shell: WebSocket; stop: () => Promise<void> }> {
    const { cluster, namespaces, tool } = request;
    const name = `terminal-${randomBytes(6).toString('hex')}`;
    const location = { cluster, name };
    const stop = () => this.stop(location);
    this.active.set(name, location);
    try {
      const credentials = await this.getCredentials();
      await this.createSecret(location, request, credentials);
      await this.call(cluster, 'pods', credentials, {
        method: 'POST',
        body: this.toPod(name, request),
      });
      await this.waitForPod(location, credentials);
      const isReadOnly = namespaces.every(({ level }) => level === 'view');
      const shell = await this.options.clusters.openShell(
        {
          cluster,
          namespace: this.options.config.namespace,
          pod: name,
          container: CONTAINER,
        },
        credentials,
        ['/bin/sh', '-c', COMMANDS[tool](isReadOnly)],
      );
      return { shell, stop };
    } catch (error) {
      await stop();
      throw error;
    }
  }

  /** For when the backend shuts down. */
  async stopAll(): Promise<void> {
    await Promise.all([...this.active.values()].map(l => this.stop(l)));
  }

  /** Removes what is left of sessions whose backend has crashed. */
  async removeOld(): Promise<void> {
    const { clusters, config, logger, maxDurationMs } = this.options;
    const credentials = await this.getCredentials();
    const names = await clusters.getClusterNames(credentials);
    const oldest = Date.now() - maxDurationMs - 2 * START_TIMEOUT_MS;
    for (const cluster of names) {
      if (config.clusters && !config.clusters.includes(cluster)) continue;
      try {
        const found = await Promise.all(
          ['secrets', 'pods'].map(type => this.list(cluster, type, APP_LABEL)),
        );
        const old = found
          .flat()
          .filter(item => Date.parse(item.creationTimestamp) < oldest)
          .map(item => item.name);
        for (const name of new Set(old)) await this.stop({ cluster, name });
      } catch (error) {
        logger.warn(
          `Could not look for old terminals in cluster '${cluster}'`,
          isError(error) ? error : undefined,
        );
      }
    }
  }

  private async stop({ cluster, name }: Location): Promise<void> {
    this.active.delete(name);
    const credentials = await this.getCredentials();
    // Independent, so that a problem with one does not keep the other
    await Promise.all(
      ['secrets', 'pods'].map(type =>
        this.call(
          cluster,
          `${type}/${name}?gracePeriodSeconds=0`,
          credentials,
          { method: 'DELETE' },
        ).catch(error => {
          if (error.name === 'NotFoundError') return;
          this.options.logger.error(
            `Could not delete ${type}/${name} in cluster '${cluster}'`,
            error,
          );
        }),
      ),
    );
  }

  private async createSecret(
    { cluster, name }: Location,
    { namespaces, user }: CliAccess & { user: string },
    credentials: BackstageCredentials,
  ) {
    const { config, maxDurationMs } = this.options;
    const { metadata } = await this.call<{ metadata: Metadata }>(
      cluster,
      'secrets',
      credentials,
      {
        method: 'POST',
        body: {
          apiVersion: 'v1',
          kind: 'Secret',
          metadata: { name, labels: toLabels(user) },
        },
      },
    );
    // Counted with the new one, so that nobody gets more by being fast.
    const own = await this.list(
      cluster,
      'secrets',
      `${APP_LABEL},${USER_LABEL}=${toLabels(user)[USER_LABEL]}`,
    );
    if (own.length > config.maxSessionsPerUser) {
      throw new ConflictError(
        `You already have ${config.maxSessionsPerUser} terminals with kubectl or k9s in cluster '${cluster}'. Close one first`,
      );
    }

    const expirationSeconds = Math.max(
      MIN_TOKEN_SECONDS,
      Math.ceil((maxDurationMs + START_TIMEOUT_MS) / 1000),
    );
    const users = await Promise.all(
      namespaces.map(async ({ namespace, level }) => {
        const account = serviceAccountOf(namespace, level);
        const { status } = await this.call<{ status: { token: string } }>(
          cluster,
          `serviceaccounts/${encodeURIComponent(account)}/token`,
          credentials,
          {
            method: 'POST',
            body: {
              apiVersion: 'authentication.k8s.io/v1',
              kind: 'TokenRequest',
              spec: {
                expirationSeconds,
                boundObjectRef: {
                  apiVersion: 'v1',
                  kind: 'Secret',
                  name,
                  uid: metadata.uid,
                },
              },
            },
          },
        ).catch(error => {
          throw new ForwardedError(
            `Could not get access as service account '${account}' of namespace '${config.namespace}'`,
            error,
          );
        });
        return { name: namespace, user: { token: status.token } };
      }),
    );
    await this.call(cluster, `secrets/${name}`, credentials, {
      method: 'PATCH',
      type: 'application/merge-patch+json',
      body: { stringData: { config: toKubeconfig(cluster, users) } },
    });
  }

  private async waitForPod(
    { cluster, name }: Location,
    credentials: BackstageCredentials,
  ) {
    const deadline = Date.now() + START_TIMEOUT_MS;
    let reason: string | undefined;
    while (Date.now() < deadline) {
      const { status } = await this.call<PodStatus>(
        cluster,
        `pods/${name}`,
        credentials,
      );
      const state = status?.containerStatuses?.[0]?.state;
      if (state?.running) return;
      reason = state?.waiting?.reason ?? status?.reason ?? status?.phase;
      if (status?.phase === 'Failed' || FATAL_REASONS.includes(reason ?? '')) {
        break;
      }
      await wait(POLL_MS);
    }
    throw new ServiceUnavailableError(
      `The pod for the terminal did not start: ${reason ?? 'unknown reason'}`,
    );
  }

  private toPod(
    name: string,
    { namespaces, user }: CliAccess & { user: string },
  ) {
    const { config, maxDurationMs } = this.options;
    const seconds = Math.ceil((maxDurationMs + START_TIMEOUT_MS) / 1000);
    const info = namespaces
      .map(({ namespace, level }) => `${namespace} (${level})`)
      .join(', ');
    return {
      apiVersion: 'v1',
      kind: 'Pod',
      metadata: { name, labels: toLabels(user) },
      spec: {
        // Also ends the pod if Backstage cannot.
        activeDeadlineSeconds: seconds,
        automountServiceAccountToken: false,
        enableServiceLinks: false,
        restartPolicy: 'Never',
        securityContext: {
          runAsNonRoot: true,
          runAsUser: 1000,
          runAsGroup: 1000,
          fsGroup: 1000,
          seccompProfile: { type: 'RuntimeDefault' },
        },
        containers: [
          {
            name: CONTAINER,
            image: config.image,
            command: ['sleep', String(seconds)],
            env: [
              { name: 'HOME', value: HOME },
              // k9s does not start without a name.
              { name: 'USER', value: 'terminal' },
              { name: 'EDITOR', value: '/usr/bin/vi' },
              {
                name: 'TERMINAL_INFO',
                value: `Namespaces: ${info}. Only kubectl is available here.`,
              },
            ],
            resources: {
              requests: { cpu: '50m', memory: '128Mi' },
              limits: { cpu: '1', memory: '512Mi' },
            },
            securityContext: {
              allowPrivilegeEscalation: false,
              readOnlyRootFilesystem: true,
              capabilities: { drop: ['ALL'] },
            },
            volumeMounts: [
              { name: 'home', mountPath: HOME },
              { name: 'tmp', mountPath: '/tmp' },
              { name: 'session', mountPath: '/session', readOnly: true },
              { name: 'ca', mountPath: '/ca', readOnly: true },
            ],
          },
        ],
        volumes: [
          { name: 'home', emptyDir: { sizeLimit: '100Mi' } },
          { name: 'tmp', emptyDir: { sizeLimit: '100Mi' } },
          { name: 'session', secret: { secretName: name } },
          // Kubernetes adds it to every namespace.
          { name: 'ca', configMap: { name: 'kube-root-ca.crt' } },
        ],
      },
    };
  }

  private async list(cluster: string, type: string, labelSelector: string) {
    const { items } = await this.call<{ items: { metadata: Metadata }[] }>(
      cluster,
      `${type}?${new URLSearchParams({ labelSelector })}`,
      await this.getCredentials(),
      { accept: ONLY_METADATA },
    );
    return items.map(item => item.metadata);
  }

  /** `path` is inside the namespace for terminals. */
  private call<T>(
    cluster: string,
    path: string,
    credentials: BackstageCredentials,
    init: Parameters<ClusterClient['call']>[3] = {},
  ): Promise<T> {
    const namespace = encodeURIComponent(this.options.config.namespace);
    return this.options.clusters.call<T>(
      cluster,
      `/api/v1/namespaces/${namespace}/${path}`,
      credentials,
      init,
    );
  }

  /** The user was checked before, and may be gone when a session ends. */
  private getCredentials() {
    return this.options.auth.getOwnServiceCredentials();
  }
}

/** Labels do not allow the characters of an entity ref. */
function toLabels(user: string): Record<string, string> {
  const [key, value] = APP_LABEL.split('=');
  const hash = createHash('sha256').update(user).digest('hex').slice(0, 40);
  return { [key]: value, [USER_LABEL]: hash };
}

function toKubeconfig(
  cluster: string,
  users: { name: string; user: { token: string } }[],
): string {
  return stringify({
    apiVersion: 'v1',
    kind: 'Config',
    clusters: [
      {
        name: cluster,
        cluster: {
          // The pod runs in the cluster, whose address may differ from outside.
          server: 'https://kubernetes.default.svc',
          'certificate-authority': '/ca/ca.crt',
        },
      },
    ],
    users,
    contexts: users.map(({ name }) => ({
      name,
      context: { cluster, user: name, namespace: name },
    })),
    'current-context': users[0].name,
  });
}

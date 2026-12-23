import { existsSync, readFileSync } from 'node:fs';
import { type IncomingMessage, request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import type { BackstageCredentials } from '@backstage/backend-plugin-api';
import {
  ForwardedError,
  NotFoundError,
  ServiceUnavailableError,
} from '@backstage/errors';
import {
  ANNOTATION_KUBERNETES_AUTH_PROVIDER,
  SERVICEACCOUNT_CA_PATH,
} from '@backstage/plugin-kubernetes-common';
import type {
  AuthenticationStrategy,
  ClusterDetails,
  KubernetesClustersSupplier,
  KubernetesCredential,
} from '@backstage/plugin-kubernetes-node';
import {
  type LogsRequest,
  type SecretTarget,
  WORKLOAD_TYPES,
  type WorkloadKind,
} from '@internal/backstage-plugin-kubernetes-workloads-common';
import { WebSocket } from 'ws';

const TIMEOUT_MS = 15_000;
/** How many of the latest lines of a log are sent at first. */
const LOG_LINES = 1000;
// Fixed, so that the browser cannot choose what is executed.
const SHELL = [
  '/bin/sh',
  '-c',
  'export TERM=xterm-256color; command -v bash >/dev/null 2>&1 && exec bash; exec sh',
];

type Connection = {
  url: string;
  options: {
    headers: Record<string, string>;
    ca?: Buffer;
    cert?: string;
    key?: string;
    rejectUnauthorized: boolean;
  };
};

/** Encoded, so that a name cannot lead to another path. */
const toPath = (namespace: string, ...parts: string[]) =>
  ['namespaces', namespace, ...parts].map(encodeURIComponent).join('/');

/** The requests that core has no function for. */
export class ClusterClient {
  constructor(
    private readonly options: {
      authStrategyMap: { [provider: string]: AuthenticationStrategy };
      clusterSupplier: KubernetesClustersSupplier;
    },
  ) {}

  /** Does the same as `kubectl rollout restart`. */
  async restart(
    target: {
      cluster: string;
      namespace: string;
      kind: WorkloadKind;
      name: string;
    },
    credentials: BackstageCredentials,
  ): Promise<void> {
    const { apiVersion, plural } = WORKLOAD_TYPES[target.kind];
    const response = await this.request(
      target.cluster,
      `/apis/${apiVersion}/${toPath(
        target.namespace,
        plural,
        target.name,
      )}?fieldManager=backstage`,
      credentials,
      {
        method: 'PATCH',
        type: 'application/strategic-merge-patch+json',
        body: JSON.stringify({
          spec: {
            template: {
              metadata: {
                annotations: {
                  'kubectl.kubernetes.io/restartedAt': new Date().toISOString(),
                },
              },
            },
          },
        }),
      },
    );
    // Has to be read for the connection to end.
    response.resume();
  }

  /** Resolves when the cluster starts to answer. Abort to stop following. */
  async openLogs(
    target: LogsRequest & { namespace: string },
    credentials: BackstageCredentials,
    signal: AbortSignal,
  ): Promise<IncomingMessage> {
    const query = new URLSearchParams({
      container: target.container,
      previous: String(target.previous),
      follow: String(target.follow),
      tailLines: String(LOG_LINES),
    });
    const path = toPath(target.namespace, 'pods', target.pod, 'log');
    return this.request(
      target.cluster,
      `/api/v1/${path}?${query}`,
      credentials,
      {
        signal,
      },
    );
  }

  /** The values of one Secret, still encoded. */
  async getSecret(
    target: SecretTarget & { namespace: string },
    credentials: BackstageCredentials,
  ): Promise<Record<string, string>> {
    const path = toPath(target.namespace, 'secrets', target.name);
    const response = await this.request(
      target.cluster,
      `/api/v1/${path}`,
      credentials,
    );
    return JSON.parse(await readBody(response)).data ?? {};
  }

  /** The names of the clusters that these credentials can see. */
  async getClusterNames(credentials: BackstageCredentials): Promise<string[]> {
    const clusters = await this.options.clusterSupplier.getClusters({
      credentials,
    });
    return clusters.map(({ name }) => name);
  }

  /** Sends and receives JSON. */
  async call<T>(
    cluster: string,
    path: string,
    credentials: BackstageCredentials,
    init: { method?: string; type?: string; body?: object; accept?: string },
  ): Promise<T> {
    const response = await this.request(cluster, path, credentials, {
      type: 'application/json',
      ...init,
      body: init.body && JSON.stringify(init.body),
    });
    return JSON.parse(await readBody(response));
  }

  /** Resolves when the shell is connected. */
  async openShell(
    target: {
      cluster: string;
      namespace: string;
      pod: string;
      container: string;
    },
    credentials: BackstageCredentials,
    command: string[] = SHELL,
  ): Promise<WebSocket> {
    const { url, options } = await this.connect(target.cluster, credentials);
    const query = new URLSearchParams({
      container: target.container,
      stdin: 'true',
      stdout: 'true',
      // A terminal has one output for everything.
      stderr: 'false',
      tty: 'true',
    });
    command.forEach(part => query.append('command', part));
    const namespace = encodeURIComponent(target.namespace);
    const pod = encodeURIComponent(target.pod);
    const socket = new WebSocket(
      `${url.replace(
        /^http/,
        'ws',
      )}/api/v1/namespaces/${namespace}/pods/${pod}/exec?${query}`,
      ['v5.channel.k8s.io', 'v4.channel.k8s.io'],
      { ...options, handshakeTimeout: TIMEOUT_MS },
    );
    return new Promise((resolve, reject) => {
      socket.once('open', () => {
        // Nothing may be lost before the caller listens.
        socket.pause();
        resolve(socket);
      });
      socket.on('error', error =>
        reject(new ForwardedError('Could not reach the cluster', error)),
      );
      socket.once('unexpected-response', (_req, res) => {
        readBody(res).then(
          text => reject(refused(res.statusCode, text)),
          reject,
        );
      });
    });
  }

  /** Resolves with the answer if it is a success. */
  private async request(
    cluster: string,
    path: string,
    credentials: BackstageCredentials,
    init: {
      method?: string;
      type?: string;
      body?: string;
      accept?: string;
      signal?: AbortSignal;
    } = {},
  ): Promise<IncomingMessage> {
    const { url, options } = await this.connect(cluster, credentials);
    const {
      method = 'GET',
      type,
      body,
      accept = 'application/json, */*',
      signal,
    } = init;
    const send = url.startsWith('https:') ? httpsRequest : httpRequest;
    return new Promise((resolve, reject) => {
      const req = send(
        `${url}${path}`,
        {
          ...options,
          method,
          signal,
          timeout: TIMEOUT_MS,
          headers: {
            ...options.headers,
            Accept: accept,
            ...(body && {
              'Content-Type': type,
              'Content-Length': Buffer.byteLength(body),
            }),
          },
        },
        res => {
          const { statusCode = 0 } = res;
          if (statusCode >= 200 && statusCode < 300) {
            // Logs can be quiet for a long time.
            req.setTimeout(0);
            resolve(res);
            return;
          }
          readBody(res).then(
            text => reject(refused(res.statusCode, text)),
            reject,
          );
        },
      );
      req.on('timeout', () => req.destroy(new Error('No answer in time')));
      req.on('error', error =>
        reject(new ForwardedError('Could not reach the cluster', error)),
      );
      req.end(body);
    });
  }

  private async connect(
    name: string,
    credentials: BackstageCredentials,
  ): Promise<Connection> {
    const { authStrategyMap, clusterSupplier } = this.options;
    const clusters = await clusterSupplier.getClusters({ credentials });
    const cluster = clusters.find(c => c.name === name);
    if (!cluster) throw new NotFoundError(`Cluster '${name}' was not found`);

    const provider = cluster.authMetadata[ANNOTATION_KUBERNETES_AUTH_PROVIDER];
    const credential = await authStrategyMap[provider]
      ?.getCredential(cluster, {})
      .catch((error): KubernetesCredential => {
        throw new ForwardedError(
          `Backstage has no credentials for cluster '${name}'`,
          error,
        );
      });
    if (
      !credential ||
      (credential.type === 'anonymous' && provider !== 'localKubectlProxy')
    ) {
      throw new ServiceUnavailableError(
        `Cluster '${name}' uses '${provider}', which needs the credentials of each user. This tab only supports clusters that Backstage has its own credentials for, such as 'serviceAccount'`,
      );
    }
    const { url, ca } = getServer(cluster, provider);
    return {
      url: url.replace(/\/+$/, ''),
      options: {
        ca,
        rejectUnauthorized: !cluster.skipTLSVerify,
        headers:
          credential.type === 'bearer token'
            ? { Authorization: `Bearer ${credential.token.trim()}` }
            : {},
        ...(credential.type === 'x509 client certificate' && {
          cert: credential.cert,
          key: credential.key,
        }),
      },
    };
  }
}

function getServer(cluster: ClusterDetails, provider: string) {
  const { KUBERNETES_SERVICE_HOST: host, KUBERNETES_SERVICE_PORT: port } =
    process.env;
  // Core also uses the cluster that Backstage runs in if there is no token.
  if (
    provider === 'serviceAccount' &&
    !cluster.authMetadata.serviceAccountToken &&
    host &&
    existsSync(SERVICEACCOUNT_CA_PATH)
  ) {
    return {
      url: `https://${host.includes(':') ? `[${host}]` : host}:${port ?? 443}`,
      ca: readFileSync(SERVICEACCOUNT_CA_PATH),
    };
  }
  let ca: Buffer | undefined;
  if (cluster.caFile) ca = readFileSync(cluster.caFile);
  else if (cluster.caData) ca = Buffer.from(cluster.caData, 'base64');
  return { url: cluster.url, ca };
}

async function readBody(stream: AsyncIterable<Buffer>): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of stream) chunks.push(chunk);
  return Buffer.concat(chunks).toString('utf8');
}

function refused(status: number | undefined, body: string): Error {
  let message = `status ${status}`;
  try {
    message = JSON.parse(body).message || message;
  } catch {
    // Not from Kubernetes itself, for example from a load balancer
  }
  // Not a NotAllowedError: Backstage's account is refused, not the user.
  return status === 404
    ? new NotFoundError(`Kubernetes: ${message}`)
    : new ServiceUnavailableError(`Kubernetes refused the request: ${message}`);
}

import { parseEntityRef } from '@backstage/catalog-model';
import { ResponseError } from '@backstage/errors';
import {
  createApiRef,
  type DiscoveryApi,
  type FetchApi,
  type IdentityApi,
} from '@backstage/frontend-plugin-api';
import type {
  CliTarget,
  ExecTarget,
  LogsRequest,
  ObjectsResponse,
  ObjectTarget,
  ObjectYaml,
  RestartRequest,
  SecretTarget,
  SecretValuesResponse,
  WorkloadsResponse,
} from '@internal/backstage-plugin-kubernetes-workloads-common';

export type WorkloadsApi = {
  /** The workloads of a Component, or of all Components of a System. */
  list(entityRef: string): Promise<WorkloadsResponse>;
  /** Replaces all pods of a workload, a few at a time. */
  restart(componentRef: string, request: RestartRequest): Promise<void>;
  /** Connects to a new shell. Close the socket to end it. */
  openShell(target: ExecTarget): Promise<WebSocket>;
  /** Starts kubectl or k9s in a new pod. Close the socket to end it. */
  openCli(target: CliTarget): Promise<WebSocket>;
  /** Resolves when the log ends. */
  readLogs(
    componentRef: string,
    request: LogsRequest,
    options: {
      signal: AbortSignal;
      onOpen: () => void;
      onText: (text: string) => void;
    },
  ): Promise<void>;
  /** The objects that are neither workloads nor pods. */
  listObjects(componentRef: string): Promise<ObjectsResponse>;
  /** Values of Secrets are masked. */
  getYaml(componentRef: string, target: ObjectTarget): Promise<ObjectYaml>;
  /** The values of a Secret. This is recorded. */
  revealSecret(
    componentRef: string,
    target: SecretTarget,
  ): Promise<SecretValuesResponse>;
};

export const workloadsApiRef = createApiRef<WorkloadsApi>({
  id: 'plugin.kubernetes.workloads',
});

export class WorkloadsClient implements WorkloadsApi {
  constructor(
    private readonly options: {
      discoveryApi: DiscoveryApi;
      fetchApi: FetchApi;
      identityApi: IdentityApi;
    },
  ) {}

  async list(entityRef: string): Promise<WorkloadsResponse> {
    return (await this.send(toPath(entityRef))).json();
  }

  async restart(componentRef: string, request: RestartRequest) {
    await this.post(`${toPath(componentRef)}/restart`, request);
  }

  async readLogs(
    componentRef: string,
    { previous, follow, ...target }: LogsRequest,
    options: Parameters<WorkloadsApi['readLogs']>[2],
  ) {
    const { signal, onOpen, onText } = options;
    const query = new URLSearchParams({
      ...target,
      previous: String(previous),
      follow: String(follow),
    });
    const response = await this.send(`${toPath(componentRef)}/logs?${query}`, {
      signal,
    });
    onOpen();
    const reader = response.body!.getReader();
    // A character can be split between two parts.
    const decoder = new TextDecoder();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return;
      onText(decoder.decode(value, { stream: true }));
    }
  }

  async listObjects(componentRef: string): Promise<ObjectsResponse> {
    return (await this.send(`${toPath(componentRef)}/objects`)).json();
  }

  async getYaml(
    componentRef: string,
    target: ObjectTarget,
  ): Promise<ObjectYaml> {
    const query = new URLSearchParams(target);
    return (await this.send(`${toPath(componentRef)}/object?${query}`)).json();
  }

  async revealSecret(
    componentRef: string,
    target: SecretTarget,
  ): Promise<SecretValuesResponse> {
    const path = `${toPath(componentRef)}/secrets/reveal`;
    return (await this.post(path, target)).json();
  }

  openShell(target: ExecTarget): Promise<WebSocket> {
    return this.connect('exec', target);
  }

  openCli(target: CliTarget): Promise<WebSocket> {
    return this.connect('cli', target);
  }

  private async connect(
    path: string,
    target: Record<string, string>,
  ): Promise<WebSocket> {
    const { discoveryApi, identityApi } = this.options;
    const url = new URL(await discoveryApi.getBaseUrl('kubernetes'));
    url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
    url.pathname += `/workloads/${path}`;
    url.search = new URLSearchParams(target).toString();
    // Browsers cannot set headers here. Backstage reads the token from the
    // list of protocols instead, which is not logged like the URL.
    const { token } = await identityApi.getCredentials();
    const socket = new WebSocket(url, token ? [token] : []);
    socket.binaryType = 'arraybuffer';
    return socket;
  }

  private post(path: string, body: object): Promise<Response> {
    return this.send(path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
  }

  private async send(path: string, init?: RequestInit): Promise<Response> {
    const { discoveryApi, fetchApi } = this.options;
    const baseUrl = await discoveryApi.getBaseUrl('kubernetes');
    const response = await fetchApi.fetch(`${baseUrl}/workloads/${path}`, init);
    if (!response.ok) throw (await ResponseError.fromResponse(response)).cause;
    return response;
  }
}

function toPath(entityRef: string): string {
  const { kind, namespace, name } = parseEntityRef(entityRef);
  return [kind.toLocaleLowerCase('en-US'), namespace, name]
    .map(encodeURIComponent)
    .join('/');
}

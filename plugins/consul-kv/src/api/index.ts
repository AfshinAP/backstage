import { parseEntityRef } from '@backstage/catalog-model';
import { ResponseError } from '@backstage/errors';
import {
  createApiRef,
  type DiscoveryApi,
  type FetchApi,
} from '@backstage/frontend-plugin-api';
import type {
  KvComponent,
  KvInfo,
  KvList,
  KvValue,
} from '@internal/backstage-plugin-consul-kv-common';

/** Keys and folders are relative to the folder of the Component. */
export type ConsulKvApi = {
  /** Lists the Components of a System that have a folder in Consul. */
  listComponents(systemRef: string): Promise<KvComponent[]>;
  getInfo(entityRef: string): Promise<KvInfo>;
  list(entityRef: string, folder: string): Promise<KvList>;
  getValue(entityRef: string, key: string): Promise<KvValue>;
  /** Creates a folder if the key ends with a slash. */
  createKey(entityRef: string, key: string, value: string): Promise<void>;
  /** Fails with a ConflictError if the key has changed since `modifyIndex`. */
  updateKey(
    entityRef: string,
    key: string,
    value: string,
    modifyIndex: number,
  ): Promise<void>;
  deleteKey(entityRef: string, key: string, modifyIndex: number): Promise<void>;
  /** Deletes a folder with everything in it. */
  deleteFolder(entityRef: string, folder: string): Promise<void>;
};

export const consulKvApiRef = createApiRef<ConsulKvApi>({
  id: 'plugin.consul-kv.api',
});

export class ConsulKvClient implements ConsulKvApi {
  constructor(
    private readonly options: {
      discoveryApi: DiscoveryApi;
      fetchApi: FetchApi;
    },
  ) {}

  async listComponents(systemRef: string): Promise<KvComponent[]> {
    const response = await this.send(systemRef, '/components');
    return (await response.json()).items;
  }

  async getInfo(entityRef: string): Promise<KvInfo> {
    return (await this.send(entityRef, '')).json();
  }

  async list(entityRef: string, folder: string): Promise<KvList> {
    const query = new URLSearchParams({ folder });
    return (await this.send(entityRef, `/keys?${query}`)).json();
  }

  async getValue(entityRef: string, key: string): Promise<KvValue> {
    const query = new URLSearchParams({ key });
    return (await this.send(entityRef, `/value?${query}`)).json();
  }

  async createKey(entityRef: string, key: string, value: string) {
    await this.send(entityRef, '/value', 'POST', { key, value });
  }

  async updateKey(
    entityRef: string,
    key: string,
    value: string,
    modifyIndex: number,
  ) {
    await this.send(entityRef, '/value', 'PUT', { key, value, modifyIndex });
  }

  async deleteKey(entityRef: string, key: string, modifyIndex: number) {
    const query = new URLSearchParams({
      key,
      modifyIndex: String(modifyIndex),
    });
    await this.send(entityRef, `/value?${query}`, 'DELETE');
  }

  async deleteFolder(entityRef: string, folder: string) {
    const query = new URLSearchParams({ folder });
    await this.send(entityRef, `/folder?${query}`, 'DELETE');
  }

  private async send(
    entityRef: string,
    path: string,
    method = 'GET',
    body?: object,
  ): Promise<Response> {
    const { kind, namespace, name } = parseEntityRef(entityRef);
    const collection = kind === 'system' ? 'systems' : 'components';
    const baseUrl = await this.options.discoveryApi.getBaseUrl('consul-kv');
    const response = await this.options.fetchApi.fetch(
      `${baseUrl}/${collection}/${encodeURIComponent(
        namespace,
      )}/${encodeURIComponent(name)}${path}`,
      {
        method,
        headers: body && { 'Content-Type': 'application/json' },
        body: body && JSON.stringify(body),
      },
    );
    if (!response.ok) throw (await ResponseError.fromResponse(response)).cause;
    return response;
  }
}

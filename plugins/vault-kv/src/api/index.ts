import { parseEntityRef } from '@backstage/catalog-model';
import { ResponseError } from '@backstage/errors';
import {
  createApiRef,
  type DiscoveryApi,
  type FetchApi,
} from '@backstage/frontend-plugin-api';
import type {
  SecretData,
  SecretDetails,
  SecretFields,
  SecretList,
  SecretValue,
  VaultComponent,
  VaultInfo,
} from '@internal/backstage-plugin-vault-kv-common';

export type VersionAction = 'delete' | 'undelete' | 'destroy';

/** Paths are relative to the folder of the Component. */
export type VaultKvApi = {
  /** Lists the Components of a System that have a folder in Vault. */
  listComponents(systemRef: string): Promise<VaultComponent[]>;
  getInfo(entityRef: string): Promise<VaultInfo>;
  list(entityRef: string, folder: string): Promise<SecretList>;
  /** The history of a secret, without values. */
  getSecret(entityRef: string, path: string): Promise<SecretDetails>;
  /** The names of the fields, without values. */
  getFields(
    entityRef: string,
    path: string,
    version: number,
  ): Promise<SecretFields>;
  /** The values. Every call is recorded in the audit log. */
  reveal(
    entityRef: string,
    path: string,
    version: number,
  ): Promise<SecretValue>;
  createSecret(
    entityRef: string,
    path: string,
    data: SecretData,
  ): Promise<void>;
  /** Fails with a ConflictError if `currentVersion` is not the latest one. */
  updateSecret(
    entityRef: string,
    path: string,
    data: SecretData,
    currentVersion: number,
  ): Promise<void>;
  /** Adds a version with the values of an old one. */
  restoreVersion(
    entityRef: string,
    path: string,
    version: number,
    currentVersion: number,
  ): Promise<void>;
  changeVersions(
    entityRef: string,
    action: VersionAction,
    path: string,
    versions: number[],
  ): Promise<void>;
  /** Removes a secret with its history. */
  destroySecret(entityRef: string, path: string): Promise<void>;
};

export const vaultKvApiRef = createApiRef<VaultKvApi>({
  id: 'plugin.vault-kv.api',
});

export class VaultKvClient implements VaultKvApi {
  constructor(
    private readonly options: {
      discoveryApi: DiscoveryApi;
      fetchApi: FetchApi;
    },
  ) {}

  async listComponents(systemRef: string): Promise<VaultComponent[]> {
    const response = await this.send(systemRef, '/components');
    return (await response.json()).items;
  }

  async getInfo(entityRef: string): Promise<VaultInfo> {
    return this.get(entityRef, '', {});
  }

  async list(entityRef: string, folder: string): Promise<SecretList> {
    return this.get(entityRef, '/secrets', { folder });
  }

  async getSecret(entityRef: string, path: string): Promise<SecretDetails> {
    return this.get(entityRef, '/secret', { path });
  }

  async getFields(
    entityRef: string,
    path: string,
    version: number,
  ): Promise<SecretFields> {
    return this.get(entityRef, '/fields', { path, version: String(version) });
  }

  async reveal(
    entityRef: string,
    path: string,
    version: number,
  ): Promise<SecretValue> {
    return this.get(entityRef, '/value', { path, version: String(version) });
  }

  async createSecret(entityRef: string, path: string, data: SecretData) {
    await this.send(entityRef, '/secret', 'POST', { path, data });
  }

  async updateSecret(
    entityRef: string,
    path: string,
    data: SecretData,
    currentVersion: number,
  ) {
    const body = { path, data, currentVersion };
    await this.send(entityRef, '/secret', 'PUT', body);
  }

  async restoreVersion(
    entityRef: string,
    path: string,
    version: number,
    currentVersion: number,
  ) {
    const body = { path, version, currentVersion };
    await this.send(entityRef, '/versions/restore', 'POST', body);
  }

  async changeVersions(
    entityRef: string,
    action: VersionAction,
    path: string,
    versions: number[],
  ) {
    await this.send(entityRef, `/versions/${action}`, 'POST', {
      path,
      versions,
    });
  }

  async destroySecret(entityRef: string, path: string) {
    const query = new URLSearchParams({ path });
    await this.send(entityRef, `/secret?${query}`, 'DELETE');
  }

  private async get(
    entityRef: string,
    path: string,
    query: Record<string, string>,
  ) {
    const search = new URLSearchParams(query);
    return (await this.send(entityRef, `${path}?${search}`)).json();
  }

  private async send(
    entityRef: string,
    path: string,
    method = 'GET',
    body?: object,
  ): Promise<Response> {
    const { kind, namespace, name } = parseEntityRef(entityRef);
    const collection = kind === 'system' ? 'systems' : 'components';
    const baseUrl = await this.options.discoveryApi.getBaseUrl('vault-kv');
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

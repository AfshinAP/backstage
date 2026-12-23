import type { LoggerService } from '@backstage/backend-plugin-api';
import { ServiceUnavailableError } from '@backstage/errors';
import type { ConsulConfig } from './config';

export type ConsulEntry = {
  value: Buffer;
  modifyIndex: number;
  /** Kept as text: flags are 64-bit and do not always fit in a number. */
  flags: string;
};

type Query = Record<string, string | undefined>;

/** Calls Consul's KV API with the token from the config. */
export class ConsulClient {
  constructor(
    private readonly config: ConsulConfig,
    private readonly logger: LoggerService,
  ) {}

  /** Lists the direct children of a folder. */
  async list(folder: string): Promise<{ keys: string[]; incomplete: boolean }> {
    const response = await this.send('GET', folder, {
      keys: '',
      separator: '/',
    });
    return {
      // Consul answers with 404 when nothing starts with the prefix.
      keys:
        response.status === 404 ? [] : ((await response.json()) as string[]),
      incomplete:
        response.headers.get('x-consul-results-filtered-by-acls') === 'true',
    };
  }

  async get(key: string): Promise<ConsulEntry | undefined> {
    const response = await this.send('GET', key);
    if (response.status === 404) return undefined;
    const text = await response.text();
    const [entry] = JSON.parse(text);
    return {
      value: Buffer.from(entry.Value ?? '', 'base64'),
      modifyIndex: entry.ModifyIndex,
      // Quotes inside of keys are escaped, so this only finds the property.
      flags: /"Flags":\s*(\d+)/.exec(text)?.[1] ?? '0',
    };
  }

  /**
   * Writes the key if it has not changed since `modifyIndex`, where 0 means
   * that it must not exist. Returns false if it has.
   */
  async put(
    key: string,
    value: string,
    options: { modifyIndex: number; flags?: string },
  ): Promise<boolean> {
    const { modifyIndex, flags } = options;
    return this.write('PUT', key, { cas: String(modifyIndex), flags }, value);
  }

  /** Returns false if the key has changed since `modifyIndex`. */
  async delete(key: string, modifyIndex: number): Promise<boolean> {
    return this.write('DELETE', key, { cas: String(modifyIndex) });
  }

  /** Deletes everything that starts with the folder. */
  async deleteFolder(folder: string): Promise<void> {
    await this.write('DELETE', folder, { recurse: '' });
  }

  private async write(
    method: string,
    key: string,
    query: Query,
    body?: string,
  ): Promise<boolean> {
    const response = await this.send(method, key, query, body);
    if (!response.ok) {
      throw new ServiceUnavailableError(
        `Consul answered with status ${response.status}`,
      );
    }
    return (await response.text()).trim() === 'true';
  }

  private async send(
    method: string,
    key: string,
    query: Query = {},
    body?: string,
  ): Promise<Response> {
    const {
      url: baseUrl,
      token,
      datacenter,
      namespace,
      partition,
    } = this.config;
    const path = key.split('/').map(encodeURIComponent).join('/');
    const url = new URL(`${baseUrl}/v1/kv/${path}`);
    const params = { ...query, dc: datacenter, ns: namespace, partition };
    for (const [name, value] of Object.entries(params)) {
      if (value !== undefined) url.searchParams.set(name, value);
    }

    let response: Response;
    try {
      response = await fetch(url, {
        method,
        headers: token ? { 'X-Consul-Token': token } : {},
        body,
        // A redirect could send the token to another host.
        redirect: 'error',
        signal: AbortSignal.timeout(30_000),
      });
    } catch (error) {
      // Users see the message of an error's cause, so it is only logged.
      this.logger.error('Could not reach Consul', error as Error);
      throw new ServiceUnavailableError('Could not reach Consul');
    }
    // Passed on, these would look like a problem with the user's own access.
    if (response.status === 401 || response.status === 403) {
      throw new ServiceUnavailableError(
        'Consul refused the request. The token that Backstage uses is not valid or has no access to this folder',
      );
    }
    if (!response.ok && response.status !== 404) {
      throw new ServiceUnavailableError(
        `Consul answered with status ${response.status}`,
      );
    }
    return response;
  }
}

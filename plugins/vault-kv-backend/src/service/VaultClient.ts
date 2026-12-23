import type { LoggerService } from '@backstage/backend-plugin-api';
import { ServiceUnavailableError } from '@backstage/errors';
import type { SecretData } from '@internal/backstage-plugin-vault-kv-common';
import type { VaultConfig } from './config';

export type VaultMetadata = {
  current_version: number;
  custom_metadata: Record<string, string> | null;
  versions: Record<
    string,
    { created_time: string; deletion_time: string; destroyed: boolean }
  >;
};

type Api = 'data' | 'subkeys' | 'metadata' | 'delete' | 'undelete' | 'destroy';
type Answer = { status: number; body: any };

/** Calls the KV version 2 API of one secret engine with the configured token. */
export class VaultClient {
  constructor(
    private readonly config: VaultConfig,
    private readonly engine: string,
    private readonly logger: LoggerService,
  ) {}

  /** Lists the direct children of a folder. */
  async list(folder: string): Promise<string[]> {
    // The same as the LIST method, which some proxies do not know.
    const { status, body } = await this.send('GET', 'metadata', folder, {
      query: { list: 'true' },
    });
    return status === 404 ? [] : body.data.keys;
  }

  async metadata(path: string): Promise<VaultMetadata | undefined> {
    const { status, body } = await this.send('GET', 'metadata', path);
    return status === 404 ? undefined : body.data;
  }

  /** Returns undefined if the version is deleted or does not exist. */
  async read(path: string, version: number): Promise<SecretData | undefined> {
    const { status, body } = await this.send('GET', 'data', path, {
      query: { version: String(version) },
    });
    return status === 404 ? undefined : body.data.data ?? undefined;
  }

  /** Like `read`, but only returns the names of the fields. */
  async fields(path: string, version: number): Promise<string[] | undefined> {
    const { status, body } = await this.send('GET', 'subkeys', path, {
      query: { version: String(version), depth: '1' },
    });
    if (status === 404 || !body.data.subkeys) return undefined;
    return Object.keys(body.data.subkeys);
  }

  /**
   * Adds a version if `currentVersion` is still the latest one, where 0 means
   * that there must not be any. Returns false if it is not.
   */
  async write(
    path: string,
    data: SecretData,
    currentVersion: number,
  ): Promise<boolean> {
    const { status, body } = await this.send('POST', 'data', path, {
      body: { options: { cas: currentVersion }, data },
      allow400: true,
    });
    if (status < 300) return true;
    if (status === 400 && errorsOf(body).includes('check-and-set')) {
      return false;
    }
    throw this.unexpected(status, body);
  }

  async changeVersions(
    action: 'delete' | 'undelete' | 'destroy',
    path: string,
    versions: number[],
  ): Promise<void> {
    const method = action === 'destroy' ? 'PUT' : 'POST';
    this.assertOk(
      await this.send(method, action, path, { body: { versions } }),
    );
  }

  /** Removes a secret with all of its versions. */
  async destroySecret(path: string): Promise<void> {
    this.assertOk(await this.send('DELETE', 'metadata', path));
  }

  private assertOk({ status, body }: Answer) {
    if (status >= 300) throw this.unexpected(status, body);
  }

  /** Users only see the status: the details may be about other paths. */
  private unexpected(status: number, body: unknown): Error {
    this.logger.error(
      `Vault answered with status ${status}: ${errorsOf(body)}`,
    );
    return new ServiceUnavailableError(`Vault answered with status ${status}`);
  }

  private async send(
    method: string,
    api: Api,
    path: string,
    options: {
      query?: Record<string, string>;
      body?: object;
      allow400?: boolean;
    } = {},
  ): Promise<Answer> {
    const { url: baseUrl, token, namespace } = this.config;
    const encode = (value: string) =>
      value.split('/').map(encodeURIComponent).join('/');
    const query = new URLSearchParams(options.query);
    const url = `${baseUrl}/v1/${encode(this.engine)}/${api}/${encode(
      path,
    )}?${query}`;

    let answer: Answer;
    try {
      const response = await fetch(url, {
        method,
        headers: {
          'X-Vault-Token': token,
          'X-Vault-Request': 'true',
          ...(namespace && { 'X-Vault-Namespace': namespace }),
          ...(options.body && { 'Content-Type': 'application/json' }),
        },
        body: options.body && JSON.stringify(options.body),
        // A redirect could send the token to another host.
        redirect: 'error',
        signal: AbortSignal.timeout(30_000),
      });
      const text = await response.text();
      answer = {
        status: response.status,
        body: response.ok && text ? JSON.parse(text) : tryParse(text),
      };
    } catch (error) {
      // Parse errors quote the text, which may be a secret.
      const reason = error instanceof SyntaxError ? 'no valid JSON' : error;
      this.logger.error(`Could not get an answer from Vault: ${reason}`);
      throw new ServiceUnavailableError('Could not reach Vault');
    }

    const { status, body } = answer;
    // Passed on, this would look like a problem with the user's own access.
    if (status === 403) {
      throw new ServiceUnavailableError(
        'Vault refused the request. The token that Backstage uses is not valid or has no access to this path',
      );
    }
    // For a missing secret, Vault answers with 404 and no errors.
    if (status === 404 && errorsOf(body)) throw this.unexpected(status, body);
    const isExpected =
      status < 300 || status === 404 || (status === 400 && options.allow400);
    if (!isExpected) throw this.unexpected(status, body);
    return answer;
  }
}

function tryParse(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

function errorsOf(body: any): string {
  return Array.isArray(body?.errors) ? body.errors.join('; ') : '';
}

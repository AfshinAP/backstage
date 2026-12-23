import {
  ConflictError,
  InputError,
  NotFoundError,
  ServiceUnavailableError,
} from '@backstage/errors';
import {
  getGitLabRequestOptions,
  type GitLabIntegrationConfig,
} from '@backstage/integration';

type Query = Record<string, string | undefined>;
type RequestOptions = { method?: string; query?: Query; body?: unknown };

/** Encodes a value as one path segment, so it cannot change the endpoint. */
export function segment(value: string): string {
  if (!value || value === '.' || value === '..') {
    throw new InputError(`'${value}' is not a valid name`);
  }
  return encodeURIComponent(value);
}

/** Calls the GitLab API with the token of the integration. */
export class GitLabClient {
  constructor(private readonly config: GitLabIntegrationConfig) {}

  /** Returns the response as is, unless GitLab cannot be used at all. */
  async fetch(path: string, options: RequestOptions = {}): Promise<Response> {
    const url = new URL(
      `${this.config.apiBaseUrl.replace(/\/+$/, '')}/${path}`,
    );
    for (const [key, value] of Object.entries(options.query ?? {})) {
      if (value !== undefined) url.searchParams.set(key, value);
    }
    return this.send(url, options);
  }

  async graphql(query: string, variables: object): Promise<any> {
    const url = new URL(this.config.apiBaseUrl.replace(/\/v4\/*$/, '/graphql'));
    const response = await this.send(url, {
      method: 'POST',
      body: { query, variables },
    });
    await assertOk(response, 'the query');
    return response.json();
  }

  async json<T = any>(
    path: string,
    what: string,
    options?: RequestOptions,
  ): Promise<T> {
    return (await this.fetchOk(path, what, options)).json() as Promise<T>;
  }

  /** Like `fetch`, but throws a readable error if GitLab refuses. */
  async fetchOk(path: string, what: string, options?: RequestOptions) {
    const response = await this.fetch(path, options);
    await assertOk(response, what);
    return response;
  }

  private async send(url: URL, options: RequestOptions): Promise<Response> {
    let response: Response;
    try {
      response = await fetch(url, {
        method: options.method ?? 'GET',
        headers: {
          ...getGitLabRequestOptions(this.config).headers,
          ...(options.body !== undefined && {
            'Content-Type': 'application/json',
          }),
        },
        body:
          options.body === undefined ? undefined : JSON.stringify(options.body),
        // A redirect could send the token to another host.
        redirect: 'error',
        signal: AbortSignal.timeout(60_000),
      });
    } catch (error) {
      throw new ServiceUnavailableError(
        `Could not reach GitLab at ${this.config.host}`,
        error,
      );
    }
    // Passed on, this would look like the user's own session has expired.
    if (response.status === 401) {
      throw new ServiceUnavailableError(
        `GitLab at ${this.config.host} rejected the token of the integration`,
      );
    }
    return response;
  }
}

async function assertOk(response: Response, what: string) {
  if (response.ok) return;
  if (response.status === 404) {
    throw new NotFoundError(`Could not find ${what} in GitLab`);
  }
  const reason = await readReason(response);
  const message = `GitLab refused ${what}: ${reason}`;
  if (response.status === 409) throw new ConflictError(message);
  if (response.status < 500) throw new InputError(message);
  throw new ServiceUnavailableError(message);
}

/** GitLab returns a string, a list or an object of lists. */
export async function readReason(response: Response): Promise<string> {
  const text = await response.text();
  try {
    const { message, error } = JSON.parse(text);
    const reason = message ?? error;
    if (typeof reason === 'string') return reason;
    if (reason) return Object.values(reason).flat().join('; ');
  } catch {
    // Not JSON, such as an error page of a reverse proxy.
  }
  return `status ${response.status}`;
}

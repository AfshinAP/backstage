import { InputError, NotFoundError, ResponseError } from '@backstage/errors';
import {
  getGitLabIntegrationRelativePath,
  getGitLabRequestOptions,
  type GitLabIntegrationConfig,
  type ScmIntegrationRegistry,
} from '@backstage/integration';

/** Reads files from the GitLab project that a config URL points to. */
export class GitLabFiles {
  static fromConfigUrl(url: string, integrations: ScmIntegrationRegistry) {
    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch {
      throw new InputError(`'${url}' is not a valid URL`);
    }
    const integration = integrations.gitlab.byUrl(parsed);
    if (!integration) {
      throw new InputError(
        `No GitLab integration is configured for ${parsed.host}`,
      );
    }
    const relative = getGitLabIntegrationRelativePath(integration.config);
    const pathname = decodeURIComponent(
      parsed.pathname.slice(relative.length),
    ).replace(/^\/+/, '');
    const match = pathname.match(/^(.+\/[^/]+)\/-\/blob\/([^/]+)\/(.+)$/);
    if (!match) {
      throw new InputError(
        `'${url}' must look like https://<host>/<group>/<project>/-/blob/<branch>/<file>`,
      );
    }
    return new GitLabFiles(integration.config, match[1], match[2], match[3]);
  }

  private constructor(
    private readonly config: GitLabIntegrationConfig,
    readonly project: string,
    readonly branch: string,
    readonly configPath: string,
  ) {}

  get projectUrl() {
    return `${this.config.baseUrl.replace(/\/+$/, '')}/${this.project}`;
  }

  get repoUrl() {
    const split = this.project.lastIndexOf('/');
    const query = new URLSearchParams({
      owner: this.project.slice(0, split),
      repo: this.project.slice(split + 1),
    });
    return `${this.config.host}?${query}`;
  }

  async getHeadCommit(): Promise<string> {
    const response = await this.get(
      `repository/branches/${encodeURIComponent(this.branch)}`,
      `branch '${this.branch}'`,
    );
    return (await response.json()).commit.id;
  }

  async readFile(path: string, commit: string): Promise<string> {
    const response = await this.get(
      `repository/files/${encodeURIComponent(path)}/raw?ref=${commit}`,
      `file '${path}'`,
    );
    return response.text();
  }

  private async get(path: string, what: string) {
    const response = await fetch(
      `${this.config.apiBaseUrl}/projects/${encodeURIComponent(
        this.project,
      )}/${path}`,
      getGitLabRequestOptions(this.config),
    );
    if (response.status === 404) {
      throw new NotFoundError(
        `Could not find ${what} in GitLab project ${this.project}`,
      );
    }
    if (!response.ok) {
      throw await ResponseError.fromResponse(response);
    }
    return response;
  }
}

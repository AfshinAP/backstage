import { parseEntityRef } from '@backstage/catalog-model';
import { ResponseError } from '@backstage/errors';
import {
  createApiRef,
  type DiscoveryApi,
  type FetchApi,
} from '@backstage/frontend-plugin-api';
import type {
  CreateMergeRequest,
  IdeSession,
  MergeRequestDetail,
  MergeRequestList,
  MergeRequestState,
  RepositoryBranch,
  RepositoryInfo,
} from '@internal/backstage-plugin-gitlab-repo-common';

export type GitlabRepoApi = {
  getRepository(systemRef: string): Promise<RepositoryInfo>;
  /** URLs that the Web IDE loads its files from and sends its requests to. */
  getIdeUrls(
    systemRef: string,
  ): Promise<{ workbenchBaseUrl: string; gitlabUrl: string }>;
  /** Opens a session for the Web IDE, or renews the one with this token. */
  openIdeSession(systemRef: string, token?: string): Promise<IdeSession>;
  closeIdeSession(systemRef: string, token: string): Promise<void>;
  listBranches(systemRef: string, search?: string): Promise<RepositoryBranch[]>;
  listMergeRequests(
    systemRef: string,
    options: { state: MergeRequestState; page: number },
  ): Promise<MergeRequestList>;
  getMergeRequest(systemRef: string, iid: number): Promise<MergeRequestDetail>;
  createMergeRequest(
    systemRef: string,
    input: CreateMergeRequest,
  ): Promise<{ iid: number }>;
  mergeMergeRequest(systemRef: string, iid: number, sha: string): Promise<void>;
};

export const gitlabRepoApiRef = createApiRef<GitlabRepoApi>({
  id: 'plugin.gitlab-repo.api',
});

function systemPath(systemRef: string) {
  const { namespace, name } = parseEntityRef(systemRef);
  return `${encodeURIComponent(namespace)}/${encodeURIComponent(name)}`;
}

export class GitlabRepoClient implements GitlabRepoApi {
  constructor(
    private readonly options: {
      discoveryApi: DiscoveryApi;
      fetchApi: FetchApi;
    },
  ) {}

  async getRepository(systemRef: string): Promise<RepositoryInfo> {
    return (await this.send(systemRef, '')).json();
  }

  async getIdeUrls(systemRef: string) {
    const baseUrl = await this.options.discoveryApi.getBaseUrl('gitlab-repo');
    return {
      workbenchBaseUrl: `${baseUrl}/assets`,
      gitlabUrl: `${baseUrl}/ide/${systemPath(systemRef)}`,
    };
  }

  async openIdeSession(systemRef: string, token?: string): Promise<IdeSession> {
    return (
      await this.send(systemRef, '/ide-session', 'POST', { token })
    ).json();
  }

  async closeIdeSession(systemRef: string, token: string): Promise<void> {
    await this.send(systemRef, '/ide-session', 'DELETE', { token });
  }

  async listBranches(
    systemRef: string,
    search = '',
  ): Promise<RepositoryBranch[]> {
    const query = new URLSearchParams({ search });
    return (await (await this.send(systemRef, `/branches?${query}`)).json())
      .items;
  }

  async listMergeRequests(
    systemRef: string,
    options: { state: MergeRequestState; page: number },
  ): Promise<MergeRequestList> {
    const query = new URLSearchParams({
      state: options.state,
      page: String(options.page),
    });
    return (await this.send(systemRef, `/merge-requests?${query}`)).json();
  }

  async getMergeRequest(
    systemRef: string,
    iid: number,
  ): Promise<MergeRequestDetail> {
    return (await this.send(systemRef, `/merge-requests/${iid}`)).json();
  }

  async createMergeRequest(
    systemRef: string,
    input: CreateMergeRequest,
  ): Promise<{ iid: number }> {
    return (
      await this.send(systemRef, '/merge-requests', 'POST', input)
    ).json();
  }

  async mergeMergeRequest(systemRef: string, iid: number, sha: string) {
    await this.send(systemRef, `/merge-requests/${iid}/merge`, 'POST', { sha });
  }

  private async send(
    systemRef: string,
    path: string,
    method = 'GET',
    body?: object,
  ): Promise<Response> {
    const baseUrl = await this.options.discoveryApi.getBaseUrl('gitlab-repo');
    const response = await this.options.fetchApi.fetch(
      `${baseUrl}/systems/${systemPath(systemRef)}${path}`,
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

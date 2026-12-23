import { ResponseError } from '@backstage/errors';
import {
  createApiRef,
  type DiscoveryApi,
  type FetchApi,
} from '@backstage/frontend-plugin-api';
import type {
  ApprovalRequest,
  ApprovalRequestDetails,
} from '@internal/backstage-plugin-scaffolder-approvals-common';

/** `waiting` are those that the signed-in user can decide about now. */
export type ApprovalView = 'waiting' | 'mine' | 'all';

export type ApprovalsApi = {
  list(view: ApprovalView): Promise<ApprovalRequest[]>;
  /** The requests of a task that the signed-in user may see. */
  listForTask(taskId: string): Promise<ApprovalRequest[]>;
  get(id: string): Promise<ApprovalRequestDetails>;
  /** A rejection needs a comment. */
  decide(
    id: string,
    decision: 'approve' | 'reject',
    comment: string,
  ): Promise<ApprovalRequest>;
};

export const approvalsApiRef = createApiRef<ApprovalsApi>({
  id: 'plugin.scaffolder-approvals.api',
});

export class ApprovalsClient implements ApprovalsApi {
  constructor(
    private readonly options: {
      discoveryApi: DiscoveryApi;
      fetchApi: FetchApi;
    },
  ) {}

  async list(view: ApprovalView): Promise<ApprovalRequest[]> {
    return (await this.send(`?${new URLSearchParams({ view })}`)).items;
  }

  async listForTask(taskId: string): Promise<ApprovalRequest[]> {
    return (await this.send(`?${new URLSearchParams({ taskId })}`)).items;
  }

  async get(id: string): Promise<ApprovalRequestDetails> {
    return this.send(`/${encodeURIComponent(id)}`);
  }

  async decide(id: string, decision: 'approve' | 'reject', comment: string) {
    return this.send(`/${encodeURIComponent(id)}/decision`, {
      decision,
      ...(comment.trim() && { comment }),
    });
  }

  private async send(path: string, body?: object) {
    const baseUrl = await this.options.discoveryApi.getBaseUrl(
      'scaffolder-approvals',
    );
    const response = await this.options.fetchApi.fetch(
      `${baseUrl}/requests${path}`,
      body && {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      },
    );
    if (!response.ok) throw (await ResponseError.fromResponse(response)).cause;
    return response.json();
  }
}

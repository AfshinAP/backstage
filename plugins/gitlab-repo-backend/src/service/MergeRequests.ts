import { ConflictError, InputError } from '@backstage/errors';
import type {
  CreateMergeRequest,
  MergeRequestChange,
  MergeRequestDetail,
  MergeRequestList,
  MergeRequestState,
  MergeRequestSummary,
  RepositoryBranch,
} from '@internal/backstage-plugin-gitlab-repo-common';
import { readReason, segment } from './GitLabClient';
import type { Repository } from './Repository';

const PAGE_SIZE = 20;
const MAX_FILES = 100;

export class MergeRequests {
  async listBranches(
    repo: Repository,
    search?: string,
  ): Promise<RepositoryBranch[]> {
    const branches: any[] = await repo.client.json(
      repo.path('repository/branches'),
      'the branches',
      { query: { per_page: '100', search: search || undefined } },
    );
    return branches.map(b => ({ name: b.name, protected: b.protected }));
  }

  async list(
    repo: Repository,
    options: { state: MergeRequestState; page: number },
  ): Promise<MergeRequestList> {
    const response = await repo.client.fetchOk(
      repo.path('merge_requests'),
      'the merge requests',
      {
        query: {
          state: options.state,
          order_by: 'updated_at',
          per_page: String(PAGE_SIZE),
          page: String(options.page),
        },
      },
    );
    const items: any[] = await response.json();
    return {
      items: items.map(toSummary),
      hasNextPage: Boolean(response.headers.get('x-next-page')),
    };
  }

  async get(repo: Repository, iid: number): Promise<MergeRequestDetail> {
    const path = repo.path(`merge_requests/${iid}`);
    const what = `merge request !${iid}`;
    const [mr, diffs, approvals] = await Promise.all([
      repo.client.json(path, what),
      repo.client.json<any[]>(`${path}/diffs`, `the changes of ${what}`, {
        query: { per_page: String(MAX_FILES) },
      }),
      // Not available in every GitLab edition.
      repo.client
        .fetch(`${path}/approvals`)
        .then(response => (response.ok ? response.json() : undefined)),
    ]);
    return {
      ...toSummary(mr),
      description: mr.description ?? '',
      sha: mr.sha,
      mergeStatus: mr.detailed_merge_status ?? 'unknown',
      sameProject: mr.source_project_id === repo.project.id,
      pipeline: mr.head_pipeline
        ? { status: mr.head_pipeline.status, webUrl: mr.head_pipeline.web_url }
        : undefined,
      approvals: approvals && {
        required: approvals.approvals_required ?? 0,
        left: approvals.approvals_left ?? 0,
        approvedBy: (approvals.approved_by ?? []).map((a: any) => a.user.name),
      },
      changes: diffs.map(toChange),
      changesTruncated:
        diffs.length === MAX_FILES && mr.changes_count !== String(MAX_FILES),
    };
  }

  async create(
    repo: Repository,
    input: CreateMergeRequest,
  ): Promise<{ iid: number }> {
    repo.assertCan('update');
    const { sourceBranch, targetBranch } = input;
    if (sourceBranch === targetBranch) {
      throw new InputError('Source and target branch must be different');
    }
    await Promise.all(
      [sourceBranch, targetBranch].map(name =>
        repo.client.json(
          repo.path(`repository/branches/${segment(name)}`),
          `branch '${name}'`,
        ),
      ),
    );
    const description = [
      withoutQuickActions(input.description ?? '').trim(),
      `Requested by \`${repo.userRef}\` in Backstage for \`${repo.systemRef}\`.`,
    ]
      .filter(Boolean)
      .join('\n\n---\n\n');

    return repo.audited(
      'merge-request-create',
      { sourceBranch, targetBranch, title: input.title },
      async () => {
        const mr = await repo.client.json(
          repo.path('merge_requests'),
          'the merge request',
          {
            method: 'POST',
            body: {
              source_branch: sourceBranch,
              target_branch: targetBranch,
              title: input.title,
              description,
              remove_source_branch: input.removeSourceBranch ?? false,
            },
          },
        );
        return { iid: mr.iid };
      },
    );
  }

  /** GitLab still enforces approvals, pipelines and conflicts. */
  async merge(repo: Repository, iid: number, sha: string): Promise<void> {
    repo.assertCan('merge');
    const path = repo.path(`merge_requests/${iid}`);
    const mr = await repo.client.json(path, `merge request !${iid}`);
    if (mr.source_project_id !== repo.project.id) {
      throw new InputError(
        `!${iid} comes from a fork and can only be merged in GitLab`,
      );
    }
    if (mr.state !== 'opened')
      throw new ConflictError(`!${iid} is ${mr.state}`);
    if (mr.sha !== sha) {
      throw new ConflictError(
        `!${iid} has new commits. Review them and merge again`,
      );
    }
    if (mr.detailed_merge_status !== 'mergeable') {
      throw new ConflictError(
        `!${iid} cannot be merged yet: GitLab reports '${mr.detailed_merge_status}'`,
      );
    }
    await repo.audited(
      'merge-request-merge',
      { iid, sha, targetBranch: mr.target_branch },
      async () => {
        // `sha` makes GitLab refuse if someone pushed in the meantime.
        const response = await repo.client.fetch(`${path}/merge`, {
          method: 'PUT',
          body: { sha },
        });
        if (!response.ok) {
          throw new ConflictError(
            `GitLab could not merge !${iid}: ${await readReason(response)}`,
          );
        }
      },
    );
  }
}

/**
 * GitLab runs lines such as `/merge` or `/approve` with the rights of the
 * shared token. The backslash turns them into plain text.
 */
function withoutQuickActions(text: string) {
  return text.replace(/^([^\S\r\n]*)\//gm, '$1\\/');
}

function toSummary(mr: any): MergeRequestSummary {
  return {
    iid: mr.iid,
    title: mr.title,
    state: mr.state,
    draft: Boolean(mr.draft),
    sourceBranch: mr.source_branch,
    targetBranch: mr.target_branch,
    author: mr.author?.name ?? '',
    updatedAt: mr.updated_at,
    webUrl: mr.web_url,
  };
}

function toChange(file: any): MergeRequestChange {
  let kind: MergeRequestChange['kind'] = 'modified';
  if (file.new_file) kind = 'added';
  else if (file.deleted_file) kind = 'deleted';
  else if (file.renamed_file) kind = 'renamed';
  return {
    oldPath: file.old_path,
    newPath: file.new_path,
    kind,
    diff: file.too_large || file.collapsed ? undefined : file.diff,
  };
}

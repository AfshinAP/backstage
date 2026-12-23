import { setTimeout as sleep } from 'node:timers/promises';
import type { AuditorService } from '@backstage/backend-plugin-api';
import { InputError, NotFoundError, ResponseError } from '@backstage/errors';
import {
  getGitLabRequestOptions,
  type ScmIntegrationRegistry,
} from '@backstage/integration';
import { createTemplateAction } from '@backstage/plugin-scaffolder-node';
import { jiraTicket } from './schemas';

type MergeRequest = {
  state: string;
  sha: string;
  target_branch: string;
  detailed_merge_status?: string;
  merge_commit_sha?: string | null;
  squash_commit_sha?: string | null;
  head_pipeline?: { status: string; web_url: string } | null;
};

/** Statuses where GitLab is still working and the answer can change. */
const PENDING_STATUSES = new Set([
  'approvals_syncing',
  'checking',
  'ci_still_running',
  'commits_status',
  'preparing',
  'unchecked',
]);
const FAILED_PIPELINES = new Set(['canceled', 'failed', 'skipped']);

/** Returns 'merge', 'wait', or throws when a person has to step in. */
function getNextStep(mr: MergeRequest): 'merge' | 'wait' {
  const status = mr.detailed_merge_status ?? 'unknown';
  if (status === 'mergeable') return 'merge';
  if (PENDING_STATUSES.has(status)) return 'wait';
  if (status === 'ci_must_pass') {
    if (mr.head_pipeline && FAILED_PIPELINES.has(mr.head_pipeline.status)) {
      throw new Error(
        `its pipeline is ${mr.head_pipeline.status}: ${mr.head_pipeline.web_url}`,
      );
    }
    return 'wait';
  }
  if (status === 'not_approved') {
    throw new Error('it needs an approval, which this template cannot give');
  }
  throw new Error(`GitLab reports '${status}'`);
}

export function createGitlabMergeRequestMergeAction(options: {
  auditor: AuditorService;
  integrations: ScmIntegrationRegistry;
  pollIntervalMs?: number;
}) {
  const { auditor, integrations, pollIntervalMs = 5000 } = options;

  return createTemplateAction({
    id: 'gitlab:merge-request:merge',
    description:
      'Merges a GitLab merge request and waits until the merge is complete',
    schema: {
      input: {
        jiraTicket,
        projectUrl: z => z.string().describe('Web URL of the GitLab project'),
        mergeRequestUrl: z => z.string(),
        baseCommit: z =>
          z.string().describe('Commit that the changed files are based on'),
        files: z =>
          z
            .array(z.string())
            .describe('Files that must not have changed since baseCommit'),
        timeoutMinutes: z =>
          z.number().positive().optional().describe('Defaults to 15'),
      },
      output: {
        mergeCommitSha: z => z.string(),
      },
    },
    async handler(ctx) {
      const { input } = ctx;
      const timeoutMinutes = input.timeoutMinutes ?? 15;
      const integration = integrations.gitlab.byUrl(input.projectUrl);
      if (!integration) {
        throw new InputError(
          `No GitLab integration is configured for ${input.projectUrl}`,
        );
      }
      const { config } = integration;
      const root = `${config.baseUrl.replace(/\/+$/, '')}/`;
      const iid = input.mergeRequestUrl.match(/\/merge_requests\/(\d+)$/)?.[1];
      if (!input.projectUrl.startsWith(root) || !iid) {
        throw new InputError(
          `'${input.mergeRequestUrl}' is not a merge request of ${input.projectUrl}`,
        );
      }
      const project = encodeURIComponent(input.projectUrl.slice(root.length));

      const request = (path: string, init?: RequestInit) =>
        fetch(`${config.apiBaseUrl}/projects/${project}/${path}`, {
          ...init,
          headers: {
            ...getGitLabRequestOptions(config).headers,
            'Content-Type': 'application/json',
          },
          signal: ctx.signal,
        });
      const getJson = async (path: string) => {
        const response = await request(path);
        if (!response.ok)
          throw (await ResponseError.fromResponse(response)).cause;
        return response.json();
      };

      const getBlob = async (file: string, ref: string) => {
        const query = `ref=${encodeURIComponent(ref)}`;
        const response = await request(
          `repository/files/${encodeURIComponent(file)}?${query}`,
        );
        if (response.status === 404) {
          throw new NotFoundError(`${file} no longer exists on ${ref}`);
        }
        if (!response.ok)
          throw (await ResponseError.fromResponse(response)).cause;
        return (await response.json()).blob_id as string;
      };
      // The commit replaces whole files, so a parallel edit would be reverted.
      const assertFilesUnchanged = async (targetBranch: string) => {
        for (const file of input.files) {
          const [before, now] = await Promise.all([
            getBlob(file, input.baseCommit),
            getBlob(file, targetBranch),
          ]);
          if (before !== now) {
            throw new Error(
              `${file} was changed on ${targetBranch} in the meantime. Start the template again`,
            );
          }
        }
      };

      const merge = async (): Promise<string> => {
        const deadline = Date.now() + timeoutMinutes * 60_000;
        let last = '';
        while (Date.now() < deadline) {
          const mr: MergeRequest = await getJson(`merge_requests/${iid}`);
          if (mr.state === 'merged') {
            return mr.merge_commit_sha ?? mr.squash_commit_sha ?? mr.sha;
          }
          if (mr.state === 'closed') throw new Error('it was closed');

          const status = mr.detailed_merge_status ?? mr.state;
          if (mr.state === 'opened' && getNextStep(mr) === 'merge') {
            await assertFilesUnchanged(mr.target_branch);
            // `sha` makes GitLab refuse if someone pushed to the branch.
            const response = await request(`merge_requests/${iid}/merge`, {
              method: 'PUT',
              body: JSON.stringify({
                sha: mr.sha,
                should_remove_source_branch: true,
              }),
            });
            if (response.ok) continue;
            // 405 and 422: GitLab is not ready yet, although it said so.
            if (response.status !== 405 && response.status !== 422) {
              throw (await ResponseError.fromResponse(response)).cause;
            }
          }
          if (status !== last) {
            ctx.logger.info(`Waiting for GitLab (${status})`);
            last = status;
          }
          await sleep(pollIntervalMs, undefined, { signal: ctx.signal });
        }
        throw new Error(
          `it was not merged within ${timeoutMinutes} minutes (last status: ${last})`,
        );
      };

      const event = await auditor.createEvent({
        eventId: 'helm-values-merge',
        severityLevel: 'medium',
        meta: {
          jiraTicket: input.jiraTicket,
          user: ctx.user?.ref ?? 'unknown',
          taskId: ctx.task.id,
          mergeRequestUrl: input.mergeRequestUrl,
        },
      });
      try {
        const mergeCommitSha = await ctx.checkpoint({
          key: `merge.${input.mergeRequestUrl}`,
          fn: merge,
        });
        await event.success({ meta: { mergeCommitSha } });
        ctx.logger.info(`Merged as ${mergeCommitSha}`);
        ctx.output('mergeCommitSha', mergeCommitSha);
      } catch (cause) {
        const error = new Error(
          `Could not merge ${input.mergeRequestUrl}: ${
            (cause as Error).message
          }`,
          { cause },
        );
        await event.fail({ error });
        throw error;
      }
    },
  });
}

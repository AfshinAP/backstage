import type { MergeRequestDetail } from '@internal/backstage-plugin-gitlab-repo-common';

/** Statuses where GitLab is still working, so the answer will change soon. */
const PENDING = new Set([
  'approvals_syncing',
  'checking',
  'preparing',
  'unchecked',
]);

const REASONS: Record<string, string> = {
  broken_status: 'There are conflicts with the target branch.',
  ci_must_pass: 'The pipeline has to succeed first.',
  ci_still_running: 'The pipeline is still running.',
  commits_status: 'The source branch has no new commits or does not exist.',
  conflict: 'There are conflicts with the target branch.',
  discussions_not_resolved: 'All discussions have to be resolved first.',
  draft_status: 'This is a draft. Mark it as ready in GitLab first.',
  need_rebase: 'The source branch has to be rebased first.',
  not_approved: 'An approval is needed first.',
  requested_changes: 'A reviewer has requested changes.',
};

export const isChecking = (mr: MergeRequestDetail) =>
  mr.state === 'opened' && PENDING.has(mr.mergeStatus);

/** Why it cannot be merged now, or undefined when it can. */
export function getBlocker(mr: MergeRequestDetail): string | undefined {
  if (!mr.sameProject) {
    return 'The branch comes from a fork. Merge it in GitLab.';
  }
  if (mr.mergeStatus === 'mergeable') return undefined;
  if (isChecking(mr)) return 'GitLab is checking if it can be merged.';
  return REASONS[mr.mergeStatus] ?? `GitLab reports '${mr.mergeStatus}'.`;
}

import type { ApprovalStatus } from '@internal/backstage-plugin-scaffolder-approvals-common';

export const STATUS_LABELS: Record<ApprovalStatus, string> = {
  pending: 'Waiting',
  approved: 'Approved',
  rejected: 'Rejected',
  expired: 'Expired',
  cancelled: 'Cancelled',
  abandoned: 'Task stopped',
};

/** How often a waiting request is loaded again. */
export const POLL_INTERVAL_MS = 5000;

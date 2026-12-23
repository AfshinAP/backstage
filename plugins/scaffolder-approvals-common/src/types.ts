import type { ChangeDiff } from './diff';

/**
 * `abandoned` means that the task stopped without an answer, for example
 * because the backend was restarted.
 */
export type ApprovalStatus =
  | 'pending'
  | 'approved'
  | 'rejected'
  | 'expired'
  | 'cancelled'
  | 'abandoned';

/** One of the approvals that a request needs. */
export type ApprovalRequirement = {
  name: string;
  /** Entity refs. A member of any of them can approve. */
  approvers: string[];
  minApprovals: number;
};

export type ApprovalDecision = {
  user: string;
  decision: 'approve' | 'reject';
  comment?: string;
  createdAt: string;
};

export type ApprovalRequest = {
  id: string;
  taskId: string;
  title: string;
  templateRef?: string;
  requestedBy: string;
  status: ApprovalStatus;
  createdAt: string;
  expiresAt: string;
  requirements: Array<ApprovalRequirement & { approvedBy: string[] }>;
  decisions: ApprovalDecision[];
  /** Whether the signed-in user can approve or reject it now. */
  canDecide: boolean;
};

export type ApprovalRequestDetails = ApprovalRequest & { diffs: ChangeDiff[] };

/** What a template asks for. Either `groups` or `ownerOf` is needed. */
export type ApprovalRequirementInput = {
  name: string;
  /** Entity refs of groups or users. */
  groups?: string[];
  /** Entity refs. The owners of each of them have to approve. */
  ownerOf?: string[];
  minApprovals?: number;
};

export type CreateApprovalRequest = {
  taskId: string;
  title: string;
  templateRef?: string;
  requestedBy: string;
  expiresAt: string;
  allowSelfApproval: boolean;
  approvals: ApprovalRequirementInput[];
  diffs: ChangeDiff[];
};

/** What the waiting task is told. */
export type ApprovalProgress = {
  status: ApprovalStatus;
  requirements: ApprovalRequest['requirements'];
  decisions: ApprovalDecision[];
};

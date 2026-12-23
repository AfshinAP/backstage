export type RepositoryInfo = {
  systemRef: string;
  projectPath: string;
  webUrl: string;
  defaultBranch: string;
  /** What the signed-in user may do. */
  can: { update: boolean; merge: boolean };
};

/** Lets the Web IDE call the backend on behalf of the user. */
export type IdeSession = { token: string; expiresAt: string };

export type RepositoryBranch = { name: string; protected: boolean };

export type MergeRequestState = 'opened' | 'merged' | 'closed';

export type MergeRequestSummary = {
  iid: number;
  title: string;
  state: string;
  draft: boolean;
  sourceBranch: string;
  targetBranch: string;
  author: string;
  updatedAt: string;
  webUrl: string;
};

export type MergeRequestChange = {
  oldPath: string;
  newPath: string;
  kind: 'added' | 'deleted' | 'renamed' | 'modified';
  /** Unified diff. Undefined when GitLab considers it too large. */
  diff?: string;
};

export type MergeRequestDetail = MergeRequestSummary & {
  description: string;
  /** Head commit. Merging needs it, so nobody merges what they have not seen. */
  sha: string;
  /** GitLab's `detailed_merge_status`. */
  mergeStatus: string;
  /** False when the branch comes from a fork. */
  sameProject: boolean;
  pipeline?: { status: string; webUrl: string };
  approvals?: { required: number; left: number; approvedBy: string[] };
  changes: MergeRequestChange[];
  /** True when there are more changed files than returned. */
  changesTruncated: boolean;
};

export type MergeRequestList = {
  items: MergeRequestSummary[];
  hasNextPage: boolean;
};

export type CreateMergeRequest = {
  sourceBranch: string;
  targetBranch: string;
  title: string;
  description?: string;
  removeSourceBranch?: boolean;
};

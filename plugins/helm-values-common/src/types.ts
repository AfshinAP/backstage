import type { ChangeDiff } from '@internal/backstage-plugin-scaffolder-approvals-common';
import type { HelmValue, HelmValuesKey } from './config';

export type HelmValuesSystem = {
  entityRef: string;
  title: string;
  description?: string;
};

export type HelmValuesFile = {
  path: string;
  title: string;
  /** `value` is null when the key is not set in the file. */
  keys: Array<HelmValuesKey & { value: HelmValue | null }>;
};

export type HelmValuesResponse = {
  system: string;
  commit: string;
  files: HelmValuesFile[];
};

export type HelmValueChange = {
  file: string;
  path: string[];
  /** The value the user saw. Null when the key was not set. */
  oldValue: HelmValue | null;
  newValue: HelmValue;
};

export type ArgoCdTarget = {
  instance: string;
  app: string;
  appNamespace?: string;
};

export type HelmValuesRenderResponse = {
  /** Repository in the scaffolder's `host?owner=..&repo=..` form. */
  repoUrl: string;
  /** Web URL of the GitLab project. */
  projectUrl: string;
  targetBranch: string;
  baseCommit: string;
  files: Array<{ path: string; content: string }>;
  /** What differs in these files. */
  diffs: ChangeDiff[];
  argocdTargets: ArgoCdTarget[];
};

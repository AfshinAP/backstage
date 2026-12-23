import { z } from 'zod';

/** Annotation on a System with the path of its GitLab project. */
export const GITLAB_PROJECT_ANNOTATION = 'gitlab.com/project-slug';

/** Annotation with the GitLab host. Needed with several integrations only. */
export const GITLAB_INSTANCE_ANNOTATION = 'gitlab.com/instance';

/**
 * File on the default branch of a GitLab project that lists the Systems that
 * may use it. Without it, a System could claim another team's project.
 */
export const GITLAB_REPO_CONFIG_PATH = '.backstage/gitlab-repo.yaml';

export const gitlabRepoConfigSchema = z
  .object({
    version: z.literal(1),
    systems: z.array(z.string().min(1)).min(1),
  })
  .strict();

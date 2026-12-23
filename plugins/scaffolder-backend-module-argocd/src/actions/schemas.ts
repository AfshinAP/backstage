import type { z as zod } from 'zod/v3';

type Z = typeof zod;

export const targetShape = (z: Z) => ({
  instance: z.string(),
  app: z.string(),
  appNamespace: z.string().optional(),
});

export const plans = (z: Z) =>
  z.array(
    z.object({
      ...targetShape(z),
      resources: z.array(
        z.object({
          group: z.string().optional(),
          kind: z.string(),
          name: z.string(),
          namespace: z.string().optional(),
        }),
      ),
    }),
  );

export const commonInput = {
  jiraTicket: (z: Z) =>
    z.string().min(1).describe('Jira ticket ID to record in the audit log'),
  projectUrl: (z: Z) =>
    z
      .string()
      .describe('GitLab project that the applications must be deployed from'),
  targetBranch: (z: Z) => z.string(),
  commit: (z: Z) => z.string().describe('Merged commit to deploy'),
  mergeRequestUrl: (z: Z) =>
    z.string().optional().describe('Shown in error messages'),
  timeoutMinutes: (z: Z) =>
    z.number().positive().optional().describe('Defaults to 10'),
};

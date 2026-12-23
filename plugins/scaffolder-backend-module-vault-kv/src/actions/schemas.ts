import type { z as zod } from 'zod/v3';

type Z = typeof zod;

/** The ID is only recorded. It is not looked up in Jira. */
export const jiraTicket = (z: Z) =>
  z
    .string()
    .regex(/^[A-Z][A-Z0-9]+-\d+$/, 'must look like ABC-123')
    .describe('Jira ticket ID to record in the audit log');

export const diffs = (z: Z) =>
  z
    .array(
      z.object({
        source: z.string(),
        name: z.string(),
        kind: z.enum(['added', 'changed']),
        patch: z.string(),
        note: z.string().optional(),
      }),
    )
    .describe('The changes in the format of `git diff`, for approval:wait');

export const system = (z: Z) =>
  z.string().describe('Entity ref of the System that the Components belong to');

export const changes = (z: Z) =>
  z
    .array(
      z.object({
        component: z.string(),
        path: z.string(),
        action: z.enum(['create', 'update']),
        currentVersion: z.number().int().min(0).optional(),
        fields: z.array(z.string()),
      }),
    )
    .min(1)
    .describe(
      'Changed secrets without values, as returned by the VaultChangesEditor field',
    );

export const mergeRequestUrl = (z: Z) =>
  z
    .string()
    .optional()
    .describe('Mentioned in errors if it was already merged by the task');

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
  z.string().describe('Entity ref of the System to change');

export const changes = (z: Z) =>
  z
    .array(
      z.object({
        file: z.string(),
        path: z.array(z.string()),
        oldValue: z.union([z.string(), z.number(), z.boolean()]).nullable(),
        newValue: z.union([z.string(), z.number(), z.boolean()]),
      }),
    )
    .min(1)
    .describe('Changed values, as returned by the HelmValuesEditor field');

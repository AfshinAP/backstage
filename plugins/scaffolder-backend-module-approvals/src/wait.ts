import { setTimeout as sleep } from 'node:timers/promises';
import type {
  AuthService,
  DiscoveryService,
} from '@backstage/backend-plugin-api';
import { InputError, NotAllowedError, ResponseError } from '@backstage/errors';
import { createTemplateAction } from '@backstage/plugin-scaffolder-node';
import { durationToMilliseconds, type HumanDuration } from '@backstage/types';
import type {
  ApprovalProgress,
  ChangeDiff,
  CreateApprovalRequest,
} from '@internal/backstage-plugin-scaffolder-approvals-common';

/** Time that the later steps need the login of the user for. */
const RESERVED_MS = 30 * 60_000;
/** With less than this, nobody would have a chance to approve. */
const MIN_WAIT_MS = 15 * 60_000;
const DEFAULT_TIMEOUT: HumanDuration = { hours: 8 };
/** The backend gives up on a task that is silent for a minute. */
const MAX_FAILURES = 8;

const isText = (value: unknown): value is string =>
  typeof value === 'string' && value !== '';

/** Lists have holes where a template expression has no value. */
const compact = (values: unknown[] | undefined) => values?.filter(isText) ?? [];

const describeMissing = ({ requirements }: ApprovalProgress) =>
  requirements
    .filter(r => r.approvedBy.length < r.minApprovals)
    .map(
      r =>
        `${r.name} (${r.approvers.join(' or ')}, ${r.approvedBy.length} of ${
          r.minApprovals
        })`,
    )
    .join(', ');

export function createApprovalWaitAction(options: {
  appUrl: string;
  auth: AuthService;
  discovery: DiscoveryService;
  pollIntervalMs?: number;
}) {
  const { auth, discovery, pollIntervalMs = 5000 } = options;
  const appUrl = options.appUrl.replace(/\/+$/, '');

  const send = async (path: string, body?: object, signal?: AbortSignal) => {
    const { token } = await auth.getPluginRequestToken({
      onBehalfOf: await auth.getOwnServiceCredentials(),
      targetPluginId: 'scaffolder-approvals',
    });
    const baseUrl = await discovery.getBaseUrl('scaffolder-approvals');
    const response = await fetch(`${baseUrl}/requests${path}`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body ?? {}),
      signal,
    });
    if (!response.ok) throw (await ResponseError.fromResponse(response)).cause;
    return response;
  };

  return createTemplateAction({
    id: 'approval:wait',
    description:
      'Shows the changes to approvers and waits until all required groups have approved. Fails if one of them rejects',
    schema: {
      input: {
        title: z => z.string().describe('Tells the approvers what this is'),
        approvals: z =>
          z
            .array(
              z.object({
                name: z.string().describe('Such as "Platform"'),
                groups: z
                  .array(z.any())
                  .optional()
                  .describe('Entity refs. A member of any of them can approve'),
                ownerOf: z
                  .array(z.any())
                  .optional()
                  .describe(
                    'Entity refs. The owners of each of them have to approve. Empty ones are left out',
                  ),
                minApprovals: z.number().int().min(1).optional(),
              }),
            )
            .min(1)
            .describe('All of these are needed'),
        diffs: z =>
          z
            .array(z.any())
            .describe(
              'Lists of changes, as returned by the `diffs` output of other actions. Empty ones are left out',
            ),
        allowSelfApproval: z =>
          z
            .boolean()
            .optional()
            .describe('Whether the user who started the task can approve'),
        timeout: z =>
          z
            .object({
              days: z.number().optional(),
              hours: z.number().optional(),
              minutes: z.number().optional(),
            })
            .optional()
            .describe(
              'Defaults to 8 hours. It is shorter if the login of the user ends before',
            ),
      },
      output: {
        summary: z => z.string().describe('Markdown list of who approved'),
      },
    },
    async handler(ctx) {
      const { input, logger, signal } = ctx;
      const requestedBy = ctx.user?.ref;
      if (!requestedBy) {
        throw new InputError('Only a signed-in user can ask for approval');
      }
      const diffs = (input.diffs as unknown[])
        .flat()
        .filter((diff): diff is ChangeDiff => Boolean(diff));
      if (!diffs.length)
        throw new InputError('There are no changes to approve');

      const now = Date.now();
      const timeoutMs = durationToMilliseconds(
        input.timeout ?? DEFAULT_TIMEOUT,
      );
      if (!(timeoutMs > 0))
        throw new InputError('The timeout must be positive');
      let deadline = now + timeoutMs;
      // The later steps act as the user, whose login cannot be renewed here.
      const { expiresAt } = await ctx.getInitiatorCredentials();
      if (expiresAt) {
        const last = new Date(expiresAt).getTime() - RESERVED_MS;
        if (last - now < Math.min(MIN_WAIT_MS, timeoutMs)) {
          throw new NotAllowedError(
            'Your login ends too soon to wait for approval. Reload Backstage and start the template again. If this happens every time, `auth.backstageTokenExpiration` is too short',
          );
        }
        deadline = Math.min(deadline, last);
      }

      const request: CreateApprovalRequest = {
        taskId: ctx.task.id,
        title: input.title,
        templateRef: ctx.templateInfo?.entityRef,
        requestedBy,
        expiresAt: new Date(deadline).toISOString(),
        allowSelfApproval: input.allowSelfApproval ?? false,
        approvals: input.approvals.map(approval => ({
          name: approval.name,
          minApprovals: approval.minApprovals,
          ...(approval.groups && { groups: compact(approval.groups) }),
          ...(approval.ownerOf && { ownerOf: compact(approval.ownerOf) }),
        })),
        diffs,
      };
      const id = await ctx.checkpoint({
        key: 'approval.request',
        fn: async () => (await (await send('', request, signal)).json()).id,
      });
      logger.info(`Waiting for approval: ${appUrl}/approvals/${id}`);
      logger.info(`Approvals are accepted until ${request.expiresAt}`);

      let failures = 0;
      let lastMissing = '';
      try {
        for (;;) {
          signal?.throwIfAborted();
          let progress: ApprovalProgress | undefined;
          try {
            progress = await (await send(`/${id}/poll`, {}, signal)).json();
            failures = 0;
          } catch (error) {
            if (signal?.aborted || ++failures > MAX_FAILURES) throw error;
            logger.warn(`Could not ask for the result: ${error}`);
          }
          if (progress && progress.status !== 'pending') {
            if (progress.status !== 'approved') {
              const rejection = progress.decisions.find(
                ({ decision }) => decision === 'reject',
              );
              throw new Error(
                rejection
                  ? `Rejected by ${rejection.user}: ${rejection.comment}`
                  : `The request is ${
                      progress.status
                    }. Missing approvals: ${describeMissing(progress)}`,
              );
            }
            const lines = progress.requirements.map(
              r => `- ${r.name}: ${r.approvedBy.join(', ')}`,
            );
            logger.info(`Approved\n${lines.join('\n')}`);
            ctx.output('summary', lines.join('\n'));
            return;
          }
          const missing = progress && describeMissing(progress);
          if (missing && missing !== lastMissing) {
            logger.info(`Missing approvals: ${missing}`);
            lastMissing = missing;
          }
          await sleep(pollIntervalMs, undefined, { signal });
        }
      } catch (error) {
        // Nobody should approve something that no longer happens.
        await send(`/${id}/cancel`).catch(cancelError =>
          logger.warn(`Could not cancel the request: ${cancelError}`),
        );
        throw error;
      }
    },
  });
}

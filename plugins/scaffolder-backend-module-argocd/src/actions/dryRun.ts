import type { AuditorService } from '@backstage/backend-plugin-api';
import { createTemplateAction } from '@backstage/plugin-scaffolder-node';
import {
  formatResource,
  getOutOfSync,
  hasAutoSync,
} from '@internal/backstage-plugin-argocd-operations-node';
import type { ArgoCdClient } from '@internal/backstage-plugin-argocd-operations-node';
import { runSync, waitForCommit } from '../operations';
import type { ArgoPlan } from '@internal/backstage-plugin-argocd-operations-node';
import { audited } from './audited';
import { commonInput, plans as plansSchema, targetShape } from './schemas';

export function createArgocdDryRunAction(options: {
  auditor: AuditorService;
  client: ArgoCdClient;
  pollIntervalMs?: number;
}) {
  const { auditor, client, pollIntervalMs = 3000 } = options;
  return createTemplateAction({
    id: 'argocd:dry-run',
    description:
      'Finds the resources that a commit changes in ArgoCD applications and does a dry run for them',
    schema: {
      input: {
        ...commonInput,
        targets: z => z.array(z.object(targetShape(z))).min(1),
      },
      output: { plans: plansSchema },
    },
    async handler(ctx) {
      const { input, logger, signal } = ctx;
      const run = {
        client,
        logger,
        signal,
        pollIntervalMs,
        deadline: Date.now() + (input.timeoutMinutes ?? 10) * 60_000,
      };

      const plans: ArgoPlan[] = [];
      for (const target of input.targets) {
        const plan = await audited(
          auditor,
          {
            eventId: 'argocd-dry-run',
            mergeRequestUrl: input.mergeRequestUrl,
            meta: {
              jiraTicket: input.jiraTicket,
              user: ctx.user?.ref ?? 'unknown',
              taskId: ctx.task.id,
              commit: input.commit,
              target,
            },
          },
          async () => {
            const { app } = await waitForCommit(run, target, input);
            if (hasAutoSync(app)) {
              logger.warn(
                `${target.app} has auto-sync on, so ArgoCD can apply the change before this dry run`,
              );
            }
            const { apply, prune } = getOutOfSync(app);
            for (const resource of prune) {
              logger.warn(
                `${formatResource(
                  resource,
                )} should be deleted. This is left to you`,
              );
            }
            if (!apply.length) {
              logger.info(`${target.app}: nothing to sync`);
              return { ...target, resources: [] };
            }
            logger.info(
              `${target.app}: dry run for ${apply
                .map(formatResource)
                .join(', ')}`,
            );
            const result = { ...target, resources: apply };
            await runSync(run, result, input, true);
            return result;
          },
        );
        plans.push(plan);
      }
      ctx.output('plans', plans);
    },
  });
}

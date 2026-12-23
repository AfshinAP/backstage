import type { AuditorService } from '@backstage/backend-plugin-api';
import { createTemplateAction } from '@backstage/plugin-scaffolder-node';
import { formatResource } from '@internal/backstage-plugin-argocd-operations-node';
import type { ArgoCdClient } from '@internal/backstage-plugin-argocd-operations-node';
import { runSync, waitForHealthy } from '../operations';
import type { ArgoPlan } from '@internal/backstage-plugin-argocd-operations-node';
import { audited } from './audited';
import { commonInput, plans as plansSchema } from './schemas';

export function createArgocdSyncAction(options: {
  auditor: AuditorService;
  client: ArgoCdClient;
  pollIntervalMs?: number;
}) {
  const { auditor, client, pollIntervalMs = 3000 } = options;
  return createTemplateAction({
    id: 'argocd:sync',
    description:
      'Syncs only the resources that argocd:dry-run checked and waits until the applications are healthy',
    schema: {
      input: { ...commonInput, plans: plansSchema },
      output: {
        summary: z => z.string().describe('Markdown summary of the result'),
      },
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

      const summary: string[] = [];
      for (const plan of input.plans as ArgoPlan[]) {
        const link = `[${plan.app}](${client.getAppUrl(plan)})`;
        if (!plan.resources.length) {
          logger.info(`${plan.app}: nothing to sync`);
          summary.push(`- ${link}: nothing to sync`);
          continue;
        }
        const names = plan.resources.map(formatResource);
        const health = await audited(
          auditor,
          {
            eventId: 'argocd-sync',
            mergeRequestUrl: input.mergeRequestUrl,
            meta: {
              jiraTicket: input.jiraTicket,
              user: ctx.user?.ref ?? 'unknown',
              taskId: ctx.task.id,
              commit: input.commit,
              app: plan.app,
              instance: plan.instance,
              resources: names,
            },
          },
          () =>
            ctx.checkpoint({
              key: `argocd.sync.${plan.instance}.${plan.appNamespace ?? ''}.${
                plan.app
              }`,
              fn: async () => {
                logger.info(`${plan.app}: syncing ${names.join(', ')}`);
                const { finishedAt } = await runSync(run, plan, input, false);
                return waitForHealthy(run, plan, finishedAt);
              },
            }),
        );
        logger.info(`${plan.app}: synced, health is ${health}`);
        summary.push(`- ${link}: synced ${names.join(', ')} (${health})`);
      }
      ctx.output('summary', summary.join('\n'));
    },
  });
}

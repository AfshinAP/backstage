import type { AuditorService } from '@backstage/backend-plugin-api';
import { createTemplateAction } from '@backstage/plugin-scaffolder-node';
import { changes, jiraTicket, system } from './schemas';

export function createHelmValuesAuditAction(options: {
  auditor: AuditorService;
}) {
  return createTemplateAction({
    id: 'helm-values:audit',
    description: 'Records a requested Helm values change in the audit log',
    schema: { input: { jiraTicket, system, changes } },
    async handler(ctx) {
      const event = await options.auditor.createEvent({
        eventId: 'helm-values-change-request',
        severityLevel: 'medium',
        meta: {
          jiraTicket: ctx.input.jiraTicket,
          user: ctx.user?.ref ?? 'unknown',
          taskId: ctx.task.id,
          system: ctx.input.system,
          changes: ctx.input.changes,
        },
      });
      await event.success();
      ctx.logger.info(
        `Recorded ${ctx.input.jiraTicket} in the audit log for ${ctx.input.system}`,
      );
    },
  });
}

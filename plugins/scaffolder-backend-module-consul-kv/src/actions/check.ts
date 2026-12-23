import type { AuditorService } from '@backstage/backend-plugin-api';
import { ConflictError, InputError, NotAllowedError } from '@backstage/errors';
import { createTemplateAction } from '@backstage/plugin-scaffolder-node';
import {
  isFolder,
  MAX_VALUE_BYTES,
  validateKey,
} from '@internal/backstage-plugin-consul-kv-common';
import {
  type ChangeDiff,
  createTextDiff,
} from '@internal/backstage-plugin-scaffolder-approvals-common';
import { type BackendOptions, createBackendClient } from '../client';
import { changes, diffs, jiraTicket, system } from './schemas';

export function createConsulKvCheckAction(
  options: BackendOptions & { auditor: AuditorService },
) {
  return createTemplateAction({
    id: 'consul-kv:check',
    description:
      'Records requested Consul changes in the audit log and checks that they can be made, without writing',
    schema: { input: { jiraTicket, system, changes }, output: { diffs } },
    async handler(ctx) {
      const { input } = ctx;
      const event = await options.auditor.createEvent({
        eventId: 'consul-kv-change-request',
        severityLevel: 'medium',
        // Values can be secret, so only names are recorded.
        meta: {
          jiraTicket: input.jiraTicket,
          user: ctx.user?.ref ?? 'unknown',
          taskId: ctx.task.id,
          system: input.system,
          changes: input.changes.map(({ component, key, action }) => ({
            component,
            key,
            action,
          })),
        },
      });
      try {
        const backend = createBackendClient(options, ctx);
        const components = await backend.listComponents(input.system);
        const seen = new Set<string>();
        const result: ChangeDiff[] = [];
        for (const change of input.changes) {
          const { component: ref, key, action } = change;
          const component = components.find(item => item.entityRef === ref);
          if (!component) {
            throw new NotAllowedError(
              `${ref} is not a part of ${input.system}`,
            );
          }
          if (!component.info) throw new NotAllowedError(component.problem);
          const { can } = component.info;
          if (!can[action]) {
            throw new NotAllowedError(
              `You are not allowed to ${action} Consul keys of ${ref}`,
            );
          }
          const name = `'${component.info.prefix}${key}'`;
          const problem = isFolder(key)
            ? 'It must not end with a slash'
            : validateKey(key);
          if (problem) throw new InputError(`${name} is not valid: ${problem}`);
          const id = JSON.stringify([ref, key]);
          if (seen.has(id)) {
            throw new InputError(`${name} is changed more than once`);
          }
          seen.add(id);
          if (Buffer.byteLength(change.value) > MAX_VALUE_BYTES) {
            throw new InputError(
              `The value of ${name} is larger than ${
                MAX_VALUE_BYTES / 1024
              } KB`,
            );
          }

          const current = await backend.getValue(ref, key);
          if (action === 'create' && current) {
            throw new ConflictError(`${name} already exists`);
          }
          if (
            action === 'update' &&
            (!current || current.modifyIndex !== change.modifyIndex)
          ) {
            throw new ConflictError(
              `${name} was changed or deleted by someone else since the form was opened. Start the template again`,
            );
          }
          const isText = !current || current.value !== undefined;
          result.push({
            ...createTextDiff({
              source: 'Consul',
              name: `${component.info.prefix}${key}`,
              before: current && (current.value ?? ''),
              after: change.value,
            }),
            ...(!isText && {
              note: 'The current value is not text, and is not shown.',
            }),
          });
          ctx.logger.info(`Can ${action} ${name}`);
        }
        ctx.output('diffs', result);
        await event.success();
      } catch (error) {
        await event.fail({ error: error as Error });
        throw error;
      }
    },
  });
}

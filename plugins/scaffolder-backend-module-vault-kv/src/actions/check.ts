import type { AuditorService } from '@backstage/backend-plugin-api';
import { ConflictError, InputError, NotAllowedError } from '@backstage/errors';
import { createTemplateAction } from '@backstage/plugin-scaffolder-node';
import {
  type ChangeDiff,
  createMaskedDiff,
} from '@internal/backstage-plugin-scaffolder-approvals-common';
import {
  isFolder,
  validateData,
  validatePath,
} from '@internal/backstage-plugin-vault-kv-common';
import { type BackendOptions, createBackendClient } from '../client';
import { changes, diffs, jiraTicket, system } from './schemas';
import { getValues } from './values';

export function createVaultKvCheckAction(
  options: BackendOptions & { auditor: AuditorService },
) {
  return createTemplateAction({
    id: 'vault-kv:check',
    description:
      'Records requested Vault changes in the audit log and checks that they can be made, without writing. Reads the values from the scaffolder secret `vaultChanges`',
    schema: { input: { jiraTicket, system, changes }, output: { diffs } },
    async handler(ctx) {
      const { input } = ctx;
      const event = await options.auditor.createEvent({
        eventId: 'vault-kv-change-request',
        severityLevel: 'medium',
        // Values can be secret, so only names are recorded.
        meta: {
          jiraTicket: input.jiraTicket,
          user: ctx.user?.ref ?? 'unknown',
          taskId: ctx.task.id,
          system: input.system,
          changes: input.changes.map(({ component, path, action }) => ({
            component,
            path,
            action,
          })),
        },
      });
      try {
        const backend = createBackendClient(options, ctx);
        const components = await backend.listComponents(input.system);
        const getData = getValues(ctx.secrets);
        const seen = new Set<string>();
        const result: ChangeDiff[] = [];
        for (const change of input.changes) {
          const { component: ref, path, action } = change;
          const component = components.find(item => item.entityRef === ref);
          if (!component) {
            throw new NotAllowedError(
              `${ref} is not a part of ${input.system}`,
            );
          }
          if (!component.info) throw new NotAllowedError(component.problem);
          const { can } = component.info;
          if (!can[action] || (action === 'update' && !can.reveal)) {
            throw new NotAllowedError(
              `You are not allowed to ${action} Vault secrets of ${ref}`,
            );
          }
          const name = `'${component.info.path}${path}'`;
          const problem = isFolder(path)
            ? 'It must not end with a slash'
            : validatePath(path) ?? validateData(getData(change));
          if (problem) throw new InputError(`${name} is not valid: ${problem}`);
          const id = JSON.stringify([ref, path]);
          if (seen.has(id)) {
            throw new InputError(`${name} is changed more than once`);
          }
          seen.add(id);

          const current = await backend.getSecret(ref, path);
          if (action === 'create' && current) {
            throw new ConflictError(`${name} already exists`);
          }
          if (
            action === 'update' &&
            (!current || current.currentVersion !== change.currentVersion)
          ) {
            throw new ConflictError(
              `${name} was changed or deleted by someone else since the form was opened. Start the template again`,
            );
          }
          // Not taken from `change.fields`, which comes from the browser.
          result.push(
            createMaskedDiff({
              source: 'Vault',
              name: `${component.info.path}${path}`,
              before: current && (await backend.getData(ref, current)),
              after: getData(change),
            }),
          );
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

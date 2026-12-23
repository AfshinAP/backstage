import { createTemplateAction } from '@backstage/plugin-scaffolder-node';
import { type BackendOptions, createBackendClient } from '../client';
import { changes, mergeRequestUrl } from './schemas';

export function createConsulKvApplyAction(options: BackendOptions) {
  return createTemplateAction({
    id: 'consul-kv:apply',
    description: 'Creates and updates Consul keys of Components',
    schema: {
      input: { changes, mergeRequestUrl },
      output: { summary: z => z.string().describe('What was written') },
    },
    async handler(ctx) {
      const { input } = ctx;
      const backend = createBackendClient(options, ctx);
      const names = input.changes.map(
        ({ component, key }) => `${key} of ${component}`,
      );

      for (const [index, change] of input.changes.entries()) {
        try {
          await backend.write(change);
        } catch (cause) {
          const lines = [
            `Could not write ${names[index]} to Consul: ${
              (cause as Error).message
            }`,
            `Written before: ${names.slice(0, index).join(', ') || 'nothing'}`,
            `Not written: ${names.slice(index).join(', ')}`,
          ];
          if (input.mergeRequestUrl) {
            lines.push(
              `The Helm values are already merged, but ArgoCD was not synced: ${input.mergeRequestUrl}`,
            );
          }
          throw new Error(lines.join('\n'), { cause });
        }
        ctx.logger.info(
          `${change.action === 'create' ? 'Created' : 'Updated'} ${
            names[index]
          }`,
        );
      }
      ctx.output('summary', names.map(name => `- ${name}`).join('\n'));
    },
  });
}

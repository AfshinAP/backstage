import { mkdir, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import {
  type AuthService,
  type DiscoveryService,
  resolveSafeChildPath,
} from '@backstage/backend-plugin-api';
import { parseEntityRef } from '@backstage/catalog-model';
import { ResponseError } from '@backstage/errors';
import { createTemplateAction } from '@backstage/plugin-scaffolder-node';
import type { HelmValuesRenderResponse } from '@internal/backstage-plugin-helm-values-common';
import { changes, diffs, jiraTicket, system } from './schemas';

export function createHelmValuesPrepareAction(options: {
  auth: AuthService;
  discovery: DiscoveryService;
}) {
  const { auth, discovery } = options;
  return createTemplateAction({
    id: 'helm-values:prepare',
    description:
      'Checks access to the System and writes the changed values files to the workspace',
    schema: {
      input: {
        jiraTicket,
        system,
        changes,
        targetPath: z =>
          z.string().describe('Workspace directory to write the files to'),
      },
      output: {
        repoUrl: z => z.string(),
        projectUrl: z => z.string(),
        targetBranch: z => z.string(),
        branchName: z => z.string(),
        baseCommit: z => z.string(),
        files: z => z.array(z.string()),
        diffs,
        description: z => z.string().describe('Merge request description'),
        argocdTargets: z =>
          z.array(
            z.object({
              instance: z.string(),
              app: z.string(),
              appNamespace: z.string().optional(),
            }),
          ),
      },
    },
    async handler(ctx) {
      const { input } = ctx;
      const { namespace, name } = parseEntityRef(input.system, {
        defaultKind: 'System',
        defaultNamespace: 'default',
      });

      // Runs as the user who started the task, so their access is checked again.
      const { token } = await auth.getPluginRequestToken({
        onBehalfOf: await ctx.getInitiatorCredentials(),
        targetPluginId: 'helm-values',
      });
      const baseUrl = await discovery.getBaseUrl('helm-values');
      const response = await fetch(
        `${baseUrl}/systems/${encodeURIComponent(
          namespace,
        )}/${encodeURIComponent(name)}/render`,
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ changes: input.changes }),
          signal: ctx.signal,
        },
      );
      if (!response.ok)
        throw (await ResponseError.fromResponse(response)).cause;
      const rendered = (await response.json()) as HelmValuesRenderResponse;

      const root = resolveSafeChildPath(ctx.workspacePath, input.targetPath);
      for (const file of rendered.files) {
        const path = resolveSafeChildPath(root, file.path);
        await mkdir(dirname(path), { recursive: true });
        await writeFile(path, file.content);
        ctx.logger.info(`Updated ${file.path}`);
      }

      const rows = input.changes.map(
        change =>
          `- \`${change.file}\`: \`${change.path.join('.')}\` from ` +
          `\`${JSON.stringify(change.oldValue)}\` to \`${JSON.stringify(
            change.newValue,
          )}\``,
      );
      ctx.output('repoUrl', rendered.repoUrl);
      ctx.output('projectUrl', rendered.projectUrl);
      ctx.output('targetBranch', rendered.targetBranch);
      ctx.output(
        'branchName',
        `helm-values/${input.jiraTicket}-${ctx.task.id.slice(0, 8)}`,
      );
      ctx.output('baseCommit', rendered.baseCommit);
      ctx.output(
        'files',
        rendered.files.map(file => file.path),
      );
      ctx.output('diffs', rendered.diffs);
      ctx.output(
        'description',
        [
          `Jira ticket: ${input.jiraTicket}`,
          `System: ${input.system}`,
          `Requested by: ${ctx.user?.ref ?? 'unknown'}`,
          `Backstage task: ${ctx.task.id}`,
          '',
          ...rows,
        ].join('\n'),
      );
      ctx.output('argocdTargets', rendered.argocdTargets);
    },
  });
}

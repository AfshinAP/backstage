import { setTimeout as sleep } from 'node:timers/promises';
import type { LoggerService } from '@backstage/backend-plugin-api';
import {
  getSourcePositions,
  hasAutoSync,
  isComparedTo,
  isMultiSource,
} from '@internal/backstage-plugin-argocd-operations-node';
import type { ArgoCdClient } from '@internal/backstage-plugin-argocd-operations-node';
import type {
  ArgoApplication,
  ArgoPlan,
  ArgoTarget,
} from '@internal/backstage-plugin-argocd-operations-node';

export type RunContext = {
  client: ArgoCdClient;
  logger: LoggerService;
  signal?: AbortSignal;
  deadline: number;
  pollIntervalMs: number;
};

export type Revision = {
  projectUrl: string;
  targetBranch: string;
  commit: string;
};

async function poll<T>(
  ctx: RunContext,
  timeoutMessage: () => string,
  check: () => Promise<T | undefined>,
): Promise<T> {
  while (Date.now() < ctx.deadline) {
    const result = await check();
    if (result !== undefined) return result;
    await sleep(ctx.pollIntervalMs, undefined, { signal: ctx.signal });
  }
  throw new Error(`Timed out: ${timeoutMessage()}`);
}

/** Waits until ArgoCD has seen the merged commit, and returns that state. */
export async function waitForCommit(
  ctx: RunContext,
  target: ArgoTarget,
  revision: Revision,
): Promise<{ app: ArgoApplication; positions: number[] }> {
  let seen: string | undefined;
  return poll(
    ctx,
    () =>
      `ArgoCD application ${target.app} did not compare against ${revision.commit} ` +
      `(it is at ${seen ?? 'an unknown revision'}). ` +
      `A newer commit on ${revision.targetBranch} also causes this`,
    async () => {
      const app = await ctx.client.getApp(target, {
        refresh: true,
        signal: ctx.signal,
      });
      const positions = getSourcePositions(app, revision);
      seen = isMultiSource(app)
        ? app.status?.sync?.revisions?.join(', ')
        : app.status?.sync?.revision;
      if (!isComparedTo(app, positions, revision.commit)) {
        return undefined;
      }
      const failure = app.status?.conditions?.find(
        c => c.type === 'ComparisonError' || c.type === 'InvalidSpecError',
      );
      if (failure) {
        throw new Error(
          `ArgoCD cannot render application ${target.app}: ${failure.message}`,
        );
      }
      return { app, positions };
    },
  );
}

/** Starts a sync of the planned resources and waits for its result. */
export async function runSync(
  ctx: RunContext,
  plan: ArgoPlan,
  revision: Revision,
  dryRun: boolean,
): Promise<{ finishedAt?: string }> {
  const what = `${dryRun ? 'dry run' : 'sync'} of ${plan.app}`;

  const before = await poll(
    ctx,
    () => `another operation kept running, so the ${what} could not start`,
    async () => {
      const { app, positions } = await waitForCommit(ctx, plan, revision);
      if (isBusy(app)) return undefined;
      try {
        await ctx.client.sync(
          plan,
          {
            dryRun,
            resources: plan.resources,
            ...getRevisionFields(app, positions, revision.commit, dryRun),
          },
          ctx.signal,
        );
      } catch (error) {
        if (/another operation is already in progress/i.test(String(error))) {
          return undefined;
        }
        throw error;
      }
      return { finishedAt: app.status?.operationState?.finishedAt };
    },
  );

  return poll(
    ctx,
    () => `the ${what} did not finish`,
    async () => {
      const app = await ctx.client.getApp(plan, { signal: ctx.signal });
      const state = app.status?.operationState;
      const sync = state?.operation?.sync as { dryRun?: boolean } | undefined;
      const isOurs =
        Boolean(state?.finishedAt) &&
        state?.finishedAt !== before.finishedAt &&
        Boolean(sync?.dryRun) === dryRun;
      if (isBusy(app) || !state || !isOurs) return undefined;

      if (state.phase !== 'Succeeded') {
        const details = (state.syncResult?.resources ?? [])
          .filter(r => r.status === 'SyncFailed')
          .map(r => `${r.kind} ${r.name}: ${r.message}`);
        throw new Error(
          [`The ${what} failed: ${state.message ?? state.phase}`, ...details]
            .join('\n')
            .trim(),
        );
      }
      for (const r of state.syncResult?.resources ?? []) {
        ctx.logger.info(`${r.kind} ${r.name}: ${r.message}`);
      }
      return { finishedAt: state.finishedAt };
    },
  );
}

/** Waits for the application to be healthy after a sync. */
export async function waitForHealthy(
  ctx: RunContext,
  target: ArgoTarget,
  finishedAt?: string,
): Promise<string> {
  let health = 'Unknown';
  return poll(
    ctx,
    () => `${target.app} was synced, but its health is still ${health}`,
    async () => {
      const app = await ctx.client.getApp(target, {
        refresh: true,
        signal: ctx.signal,
      });
      health = app.status?.health?.status ?? 'Unknown';
      // Health from before the sync says nothing about the new version.
      const isFresh =
        !finishedAt ||
        Date.parse(app.status?.reconciledAt ?? '') >= Date.parse(finishedAt);
      // Suspended means that a rollout is paused on purpose.
      return isFresh && ['Healthy', 'Suspended'].includes(health)
        ? health
        : undefined;
    },
  );
}

function isBusy(app: ArgoApplication) {
  const phase = app.status?.operationState?.phase;
  return (
    Boolean(app.operation) || phase === 'Running' || phase === 'Terminating'
  );
}

function getRevisionFields(
  app: ArgoApplication,
  positions: number[],
  commit: string,
  dryRun: boolean,
) {
  // With auto-sync on, ArgoCD refuses a real sync to a fixed commit.
  if (!dryRun && hasAutoSync(app)) return {};
  return isMultiSource(app)
    ? { revisions: positions.map(() => commit), sourcePositions: positions }
    : { revision: commit };
}

import { mockServices } from '@backstage/backend-test-utils';
import { ConfigReader } from '@backstage/config';
import { createMockActionContext } from '@backstage/plugin-scaffolder-node-test-utils';
import { ArgoCdClient } from '@internal/backstage-plugin-argocd-operations-node';
import { createArgocdDryRunAction } from './dryRun';
import { createArgocdSyncAction } from './sync';

const projectUrl = 'https://gitlab.example.com/group/payments';
const deployment = {
  group: 'apps',
  kind: 'Deployment',
  name: 'web',
  namespace: 'prod',
};

/** A small ArgoCD server with one application. */
class FakeArgo {
  syncs: any[] = [];
  refuseSync: string[] = [];
  outcome: object = { phase: 'Succeeded' };
  health = 'Healthy';
  clock = 0;
  app: any = {
    metadata: { name: 'payments' },
    spec: {
      source: {
        repoURL: 'git@gitlab.example.com:group/payments.git',
        targetRevision: 'main',
      },
    },
    status: {
      sync: { revision: 'sha' },
      resources: [
        { ...deployment, status: 'OutOfSync' },
        { kind: 'Service', name: 'web', status: 'Synced' },
        {
          kind: 'ConfigMap',
          name: 'old',
          status: 'OutOfSync',
          requiresPruning: true,
        },
        { kind: 'Job', name: 'migrate', status: 'OutOfSync', hook: true },
      ],
    },
  };

  private now() {
    return new Date(Date.UTC(2026, 0, 1, 0, 0, this.clock++)).toISOString();
  }

  fetch = async (input: any, init?: any) => {
    const url = new URL(String(input));
    expect(init.headers.Authorization).toBe('Bearer token');
    if (url.pathname === '/api/v1/applications/payments/sync') {
      const message = this.refuseSync.shift();
      if (message) return Response.json({ message }, { status: 400 });
      const body = JSON.parse(init.body);
      this.syncs.push(body);
      this.app.status.operationState = {
        operation: { sync: { dryRun: body.dryRun } },
        startedAt: this.now(),
        finishedAt: this.now(),
        ...this.outcome,
      };
      return Response.json({});
    }
    expect(url.pathname).toBe('/api/v1/applications/payments');
    this.app.status.health = { status: this.health };
    this.app.status.reconciledAt = this.now();
    return Response.json(this.app);
  };
}

describe('ArgoCD actions', () => {
  let argo: FakeArgo;
  const createEvent = jest.fn(async (_: unknown) => ({
    success: jest.fn(),
    fail: jest.fn(),
  }));
  const options = {
    auditor: mockServices.auditor.mock({ createEvent }),
    pollIntervalMs: 1,
    client: ArgoCdClient.fromConfig(
      new ConfigReader({
        argocd: {
          appLocatorMethods: [
            {
              type: 'config',
              instances: [
                { name: 'primary', url: 'https://argo.test', token: 'token' },
              ],
            },
          ],
        },
      }),
      mockServices.logger.mock(),
    ),
  };
  const common = {
    jiraTicket: 'ABC-1',
    projectUrl,
    targetBranch: 'main',
    commit: 'sha',
    mergeRequestUrl: 'http://mr',
    timeoutMinutes: 0.005,
  };
  const target = { instance: 'primary', app: 'payments' };

  const run = async (action: any, input: object) => {
    const ctx = createMockActionContext({ input: { ...common, ...input } });
    await action.handler(ctx as any);
    return Object.fromEntries((ctx.output as jest.Mock).mock.calls);
  };
  const dryRun = () =>
    run(createArgocdDryRunAction(options), { targets: [target] });
  const sync = (resources: object[] = [deployment]) =>
    run(createArgocdSyncAction(options), {
      plans: [{ ...target, resources }],
    });

  beforeEach(() => {
    jest.clearAllMocks();
    argo = new FakeArgo();
    jest.spyOn(global, 'fetch').mockImplementation(argo.fetch);
  });
  afterEach(() => jest.restoreAllMocks());

  it('does a dry run for the out-of-sync resources only', async () => {
    const { plans } = await dryRun();
    expect(plans).toEqual([{ ...target, resources: [deployment] }]);
    expect(argo.syncs).toEqual([
      {
        name: 'payments',
        dryRun: true,
        prune: false,
        revision: 'sha',
        resources: [deployment],
      },
    ]);
    expect(createEvent.mock.calls[0][0]).toMatchObject({
      eventId: 'argocd-dry-run',
      meta: { jiraTicket: 'ABC-1' },
    });
  });

  it('syncs the planned resources and waits for health', async () => {
    const { summary } = await sync();
    expect(argo.syncs).toMatchObject([
      { dryRun: false, prune: false, resources: [deployment] },
    ]);
    expect(summary).toBe(
      '- [payments](https://argo.test/applications/payments): synced Deployment prod/web (Healthy)',
    );
  });

  it('never syncs when no resources changed', async () => {
    argo.app.status.resources = [];
    const { plans } = await dryRun();
    expect(plans).toEqual([{ ...target, resources: [] }]);
    const { summary } = await sync([]);
    expect(summary).toContain('nothing to sync');
    expect(argo.syncs).toEqual([]);
    await expect(
      options.client.sync(target, { dryRun: false, resources: [] }),
    ).rejects.toThrow('Refusing to sync');
  });

  it('refuses applications of another project or branch', async () => {
    argo.app.spec.source.repoURL = 'https://gitlab.example.com/group/other';
    await expect(dryRun()).rejects.toThrow('is not deployed from');
    await expect(sync()).rejects.toThrow('is not deployed from');
    argo.app.spec.source = { repoURL: projectUrl, targetRevision: 'v1' };
    await expect(dryRun()).rejects.toThrow("follows 'v1', not 'main'");
    expect(argo.syncs).toEqual([]);
  });

  it('reports why a dry run failed and how to undo the change', async () => {
    argo.outcome = {
      phase: 'Failed',
      message: 'one or more objects failed',
      syncResult: {
        resources: [
          {
            kind: 'Deployment',
            name: 'web',
            status: 'SyncFailed',
            message: 'bad replicas',
          },
        ],
      },
    };
    await expect(dryRun()).rejects.toThrow(
      /Deployment web: bad replicas\n.*revert http:\/\/mr/,
    );
  });

  it('waits for another operation to finish', async () => {
    argo.refuseSync = ['another operation is already in progress'];
    await dryRun();
    expect(argo.syncs).toHaveLength(1);
  });

  it('reports the reason when ArgoCD refuses a sync', async () => {
    argo.refuseSync = ['cannot sync: blocked by sync window'];
    await expect(sync()).rejects.toThrow('blocked by sync window');
  });

  it('stops when ArgoCD is at another commit', async () => {
    argo.app.status.sync.revision = 'newer';
    await expect(dryRun()).rejects.toThrow(/did not compare against sha/);
    expect(argo.syncs).toEqual([]);
  });

  it('stops when the application does not become healthy', async () => {
    argo.health = 'Degraded';
    await expect(sync()).rejects.toThrow(/health is still Degraded/);
  });

  it('pins only the matching source of a multi-source application', async () => {
    argo.app.spec = {
      sources: [
        { repoURL: 'https://charts.example.com', targetRevision: '1.0.0' },
        { repoURL: `${projectUrl}.git`, targetRevision: 'main' },
      ],
    };
    argo.app.status.sync = { revisions: ['1.0.0', 'sha'] };
    await dryRun();
    expect(argo.syncs[0]).toMatchObject({
      revisions: ['sha'],
      sourcePositions: [2],
    });
    expect(argo.syncs[0].revision).toBeUndefined();
  });

  it('does not pin a real sync when auto-sync is on', async () => {
    argo.app.spec.syncPolicy = { automated: {} };
    await dryRun();
    await sync();
    expect(argo.syncs.map(s => s.revision)).toEqual(['sha', undefined]);
  });
});

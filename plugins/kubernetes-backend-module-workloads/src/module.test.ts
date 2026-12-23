import {
  createServer,
  get,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from 'node:http';
import type { AddressInfo } from 'node:net';
import { createBackendModule } from '@backstage/backend-plugin-api';
import {
  mockCredentials,
  mockServices,
  startTestBackend,
} from '@backstage/backend-test-utils';
import { catalogServiceMock } from '@backstage/plugin-catalog-node/testUtils';
import kubernetesPlugin from '@backstage/plugin-kubernetes-backend';
import {
  kubernetesAuthStrategyExtensionPoint,
  kubernetesFetcherExtensionPoint,
} from '@backstage/plugin-kubernetes-node';
import { AuthorizeResult } from '@backstage/plugin-permission-common';
import request from 'supertest';
import { WebSocket, WebSocketServer } from 'ws';
import { parse } from 'yaml';
import { kubernetesModuleWorkloads } from './module';

const TOKEN = 'cluster-token';
const WEB = 'component:default/web';

const component = (
  name: string,
  {
    namespace = 'pay',
    owner = 'team',
    annotations = {},
  }: {
    namespace?: string;
    owner?: string;
    annotations?: Record<string, string>;
  } = {},
) => ({
  apiVersion: 'backstage.io/v1alpha1',
  kind: 'Component',
  metadata: {
    name,
    namespace: 'default',
    annotations: {
      'backstage.io/kubernetes-id': name,
      ...(namespace && { 'backstage.io/kubernetes-namespace': namespace }),
      ...annotations,
    },
  },
  spec: { owner },
  relations: [{ type: 'ownedBy', targetRef: `group:default/${owner}` }],
});

const meta = (name: string, app: string, extra: object = {}) => ({
  name,
  namespace: 'pay',
  uid: `uid-${name}`,
  labels: { 'backstage.io/kubernetes-id': app },
  creationTimestamp: '2026-01-01T00:00:00Z',
  ...extra,
});
const pod = (name: string, app: string, owner?: string, extra: any = {}) => ({
  metadata: meta(name, app, {
    ...(owner && { ownerReferences: [{ uid: `uid-${owner}` }] }),
    ...extra.metadata,
  }),
  spec: { nodeName: 'node-1', containers: [{ name: 'main', image: 'nginx' }] },
  status: {
    phase: 'Running',
    containerStatuses: [
      {
        name: 'main',
        ready: true,
        restartCount: 0,
        state: { running: { startedAt: '2026-01-01T00:00:00Z' } },
      },
    ],
    ...extra.status,
  },
});
const done = { observedGeneration: 1, readyReplicas: 1, updatedReplicas: 1 };
const deployment = (name: string, app = name, spec: object = {}) => ({
  metadata: meta(name, app, {
    generation: 1,
    annotations: { 'deployment.kubernetes.io/revision': '2' },
  }),
  spec: { replicas: 1, ...spec },
  status: { ...done, replicas: 1, availableReplicas: 1 },
});
const replicaSet = (name: string, owner: string, revision: string) => ({
  metadata: meta(name, owner, {
    ownerReferences: [{ uid: `uid-${owner}` }],
    annotations: { 'deployment.kubernetes.io/revision': revision },
  }),
});

type Objects = Record<string, any[]>;
let objects: Objects;
let patches: { path: string; type?: string; body: any }[];
let patchStatus: number;
let reads: string[];
/** The shells that the fake cluster has open, and what they have received. */
let shells: { url: URL; socket: WebSocket; received: Buffer[] }[];
let refuseShell: boolean;
/** The logs that were asked for. */
let logs: { url: URL; res: ServerResponse; isClosed: boolean }[];
let logStatus: number;
/** The Secrets and pods of kubectl and k9s, by path. */
let cliObjects: Map<string, any>;
let tokenRequests: { account: string; body: any }[];
/** Paths of the namespace for terminals that the cluster refuses. */
let refusedCli: string | undefined;
let podState: object;
/** Types that the account of Backstage may not list. */
let refusedTypes: string[];

/** Behaves like the parts of the Kubernetes API that are used. */
function startCluster(): Server {
  const server = createServer(async (req, res) => {
    const url = new URL(req.url!, 'http://cluster');
    const answer = (status: number, body: object) => {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    if (req.headers.authorization !== `Bearer ${TOKEN}`) {
      answer(401, { message: 'Unauthorized' });
      return;
    }
    const cliPath = url.pathname.split('/namespaces/terminals/')[1];
    if (cliPath) {
      let text = '';
      for await (const chunk of req) text += chunk;
      const body = text ? JSON.parse(text) : undefined;
      const type = cliPath.split('/')[0];
      if (refusedCli && cliPath.startsWith(refusedCli)) {
        answer(403, { message: `no ${refusedCli}` });
      } else if (type === 'serviceaccounts') {
        const account = cliPath.split('/')[1];
        tokenRequests.push({ account, body });
        answer(201, { status: { token: `token-of-${account}` } });
      } else if (req.method === 'POST') {
        const metadata = {
          uid: `uid-${body.metadata.name}`,
          creationTimestamp: new Date().toISOString(),
          ...body.metadata,
        };
        cliObjects.set(`${type}/${metadata.name}`, { ...body, metadata });
        answer(201, { metadata });
      } else if (req.method === 'PATCH') {
        Object.assign(cliObjects.get(cliPath), body);
        answer(200, {});
      } else if (req.method === 'DELETE') {
        answer(cliObjects.delete(cliPath) ? 200 : 404, { message: 'gone' });
      } else if (cliPath.includes('/')) {
        const status = { containerStatuses: [{ state: podState }] };
        answer(200, { ...cliObjects.get(cliPath), status });
      } else {
        const wanted = url.searchParams.get('labelSelector')!.split(',');
        const items = [...cliObjects]
          .filter(([path]) => path.startsWith(`${type}/`))
          .map(([, { metadata }]) => ({ metadata }))
          .filter(({ metadata }) =>
            wanted.every(label => {
              const [key, value] = label.split('=');
              return metadata.labels[key] === value;
            }),
          );
        answer(200, { items });
      }
      return;
    }
    if (req.method === 'PATCH') {
      let body = '';
      for await (const chunk of req) body += chunk;
      patches.push({
        path: url.pathname,
        type: req.headers['content-type'],
        body: JSON.parse(body),
      });
      answer(patchStatus, { message: 'no patching' });
      return;
    }
    reads.push(url.pathname);
    if (url.pathname.endsWith('/log')) {
      const log = { url, res, isClosed: false };
      res.on('close', () => {
        log.isClosed = true;
      });
      logs.push(log);
      if (logStatus !== 200) {
        answer(logStatus, { message: 'container is waiting to start' });
        return;
      }
      res.writeHead(200, { 'Content-Type': 'text/plain' });
      res.write('first\n');
      if (url.searchParams.get('follow') !== 'true') res.end('last\n');
      return;
    }
    const secret = /^\/api\/v1\/.*\/secrets\/(.*)$/.exec(url.pathname)?.[1];
    if (secret) {
      const found = objects.secrets.find(o => o.metadata.name === secret);
      answer(found ? 200 : 404, found ?? { message: 'not found' });
      return;
    }
    const plural = url.pathname.split('/').pop()!;
    const [, app] = /kubernetes-id=(.*)$/.exec(
      url.searchParams.get('labelSelector') ?? '',
    ) ?? [undefined, undefined];
    // On purpose, this does not look at the namespace of the request.
    answer(200, {
      items: (objects[plural] ?? []).filter(
        item => item.metadata.labels['backstage.io/kubernetes-id'] === app,
      ),
    });
  });
  const sockets = new WebSocketServer({ noServer: true });
  server.on('upgrade', (req, socket, head) => {
    if (refuseShell || req.headers.authorization !== `Bearer ${TOKEN}`) {
      const body = '{"message":"pods \\"x\\" is forbidden"}';
      socket.end(
        `HTTP/1.1 403 Forbidden\r\nContent-Length: ${body.length}\r\n\r\n${body}`,
      );
      return;
    }
    sockets.handleUpgrade(req, socket, head, ws => {
      const shell = {
        url: new URL(req.url!, 'http://cluster'),
        socket: ws,
        received: [] as Buffer[],
      };
      ws.on('message', data => shell.received.push(data as Buffer));
      shells.push(shell);
      ws.send(Buffer.from('\x01$ '));
    });
  });
  return server.listen(0, '127.0.0.1');
}

/**
 * Core loads its Kubernetes client with a native import(), which Jest does not
 * support. These do the same without it.
 */
const coreWithoutClient = createBackendModule({
  pluginId: 'kubernetes',
  moduleId: 'test',
  register(reg) {
    reg.registerInit({
      deps: {
        auth: kubernetesAuthStrategyExtensionPoint,
        fetcher: kubernetesFetcherExtensionPoint,
      },
      async init({ auth, fetcher }) {
        auth.addAuthStrategy('serviceAccount', {
          getCredential: async ({ authMetadata }) => ({
            type: 'bearer token',
            token: authMetadata.serviceAccountToken,
          }),
          validateCluster: () => [],
          presentAuthMetadata: () => ({}),
        });
        fetcher.addFetcher({
          fetchPodMetricsByNamespaces: async () => ({
            errors: [],
            responses: [],
          }),
          fetchObjectsForService: async params => {
            const { clusterDetails, credential, labelSelector } = params;
            const { token } = credential as { token: string };
            const types = [
              ...params.objectTypesToFetch,
              ...params.customResources,
            ];
            const load = async (type: (typeof types)[number]) => {
              const res = await fetch(
                `${clusterDetails.url}/${type.group}/namespaces/${
                  params.namespace
                }/${type.plural}?labelSelector=${encodeURIComponent(
                  labelSelector!,
                )}`,
                { headers: { Authorization: `Bearer ${token}` } },
              );
              const { items } = (await res.json()) as { items: any[] };
              return { type: type.objectType, resources: items } as any;
            };
            const isRefused = (type: { plural: string }) =>
              refusedTypes.includes(type.plural);
            return {
              errors: types.filter(isRefused).map(type => ({
                errorType: 'UNAUTHORIZED_ERROR' as const,
                statusCode: 403,
                resourcePath: type.plural,
              })),
              responses: await Promise.all(
                types.filter(type => !isRefused(type)).map(load),
              ),
            };
          },
        });
      },
    });
  },
});

const waitFor = async (check: () => boolean) => {
  const deadline = Date.now() + 4000;
  while (!check()) {
    if (Date.now() > deadline) throw new Error('Timed out');
    await new Promise(resolve => setTimeout(resolve, 10));
  }
};

describe('kubernetes workloads module', () => {
  /** Entries are `permission` or `permission entityRef`. */
  let denied: Set<string>;
  const authorize = jest.fn(
    async (requests: any[]): Promise<any[]> =>
      requests.map(({ permission, resourceRef }) => {
        const name = permission.name.split('.').pop();
        const isDenied =
          !permission.name.startsWith('kubernetes-workloads.entity.') ||
          denied.has(name) ||
          denied.has(`${name} ${resourceRef}`);
        return {
          result: isDenied ? AuthorizeResult.DENY : AuthorizeResult.ALLOW,
        };
      }),
  );
  const auditor = mockServices.auditor.mock();
  const auditEvent = { success: jest.fn(), fail: jest.fn() };
  const audited = () =>
    auditor.createEvent.mock.calls
      .map(([event]) => event)
      // The core plugin writes its own events.
      .filter(event => /^(workload|pod|secret|kubectl)-/.test(event.eventId));

  const scheduler = mockServices.scheduler.mock();
  const start = (cluster: Server, terminal?: object, extra?: object) => {
    const url = `http://127.0.0.1:${(cluster.address() as AddressInfo).port}`;
    const shared = { url, skipMetricsLookup: true };
    return startTestBackend({
      features: [
        kubernetesPlugin,
        kubernetesModuleWorkloads,
        coreWithoutClient,
        auditor.factory,
        scheduler.factory,
        mockServices.permissions.mock({ authorize }).factory,
        mockServices.rootConfig.factory({
          data: {
            kubernetes: {
              serviceLocatorMethod: { type: 'multiTenant' },
              objectTypes: [
                'pods',
                'deployments',
                'replicasets',
                'statefulsets',
                'daemonsets',
              ],
              clusterLocatorMethods: [
                {
                  type: 'config',
                  clusters: [
                    {
                      ...shared,
                      name: 'main',
                      authProvider: 'serviceAccount',
                      serviceAccountToken: TOKEN,
                    },
                    {
                      ...shared,
                      name: 'other',
                      authProvider: 'serviceAccount',
                      serviceAccountToken: TOKEN,
                    },
                  ],
                },
              ],
            },
            kubernetesWorkloads: {
              terminal,
              ...extra,
              allowedNamespaces: [
                {
                  namespace: 'pay',
                  cluster: 'main',
                  owners: ['group:default/team'],
                },
                { namespace: 'elsewhere', owners: ['others'] },
              ],
            },
          },
        }),
        catalogServiceMock.factory({
          entities: [
            component('web'),
            component('api'),
            component('foreign', { owner: 'others' }),
            component('stolen', { namespace: 'elsewhere' }),
            component('no-namespace', { namespace: '' }),
            {
              ...component('plain'),
              metadata: { name: 'plain', namespace: 'default' },
            },
            {
              ...component('shop'),
              kind: 'System',
              relations: ['web', 'api', 'stolen', 'plain', 'gone']
                .map(name => ({
                  type: 'hasPart',
                  targetRef: `component:default/${name}`,
                }))
                .concat({ type: 'hasPart', targetRef: 'api:default/x' }),
            },
            { ...component('empty'), kind: 'System', relations: [] },
            { ...component('web'), kind: 'API' },
          ],
        }),
      ],
    });
  };

  let cluster: Server;
  let backend: Awaited<ReturnType<typeof start>>;
  beforeAll(async () => {
    cluster = startCluster();
    await new Promise(resolve => cluster.once('listening', resolve));
    backend = await start(cluster);
  });
  afterAll(() => {
    cluster.close();
    cluster.closeAllConnections();
  });

  beforeEach(() => {
    denied = new Set();
    patches = [];
    patchStatus = 200;
    reads = [];
    shells = [];
    refuseShell = false;
    cliObjects = new Map();
    tokenRequests = [];
    refusedCli = undefined;
    podState = { running: {} };
    scheduler.scheduleTask.mockResolvedValue(undefined);
    logs = [];
    logStatus = 200;
    refusedTypes = [];
    objects = {
      deployments: [deployment('web'), deployment('api')],
      replicasets: [
        replicaSet('web-1', 'web', '1'),
        replicaSet('web-2', 'web', '2'),
        replicaSet('api-2', 'api', '2'),
      ],
      pods: [
        pod('web-2-a', 'web', 'web-2'),
        pod('api-2-a', 'api', 'api-2'),
        pod('job-x', 'web'),
      ],
    };
    auditEvent.success.mockReset().mockResolvedValue(undefined);
    auditEvent.fail.mockReset().mockResolvedValue(undefined);
    auditor.createEvent.mockReset().mockResolvedValue(auditEvent as any);
  });
  afterEach(() => {
    shells.forEach(shell => shell.socket.terminate());
    logs.forEach(log => log.res.destroy());
  });

  const list = (name = 'web', kind = 'component') =>
    request(backend.server).get(
      `/api/kubernetes/workloads/${kind}/default/${name}`,
    );
  const restart = (body: object = {}, name = 'web') =>
    request(backend.server)
      .post(`/api/kubernetes/workloads/component/default/${name}/restart`)
      .send({ cluster: 'main', kind: 'Deployment', name: 'web', ...body });

  describe('listing', () => {
    it('returns workloads with their pods and what the user may do', async () => {
      denied.add('exec');
      const res = await list();
      expect(res.status).toBe(200);
      expect(res.body.components).toEqual([
        {
          entityRef: WEB,
          title: 'web',
          can: {
            restart: true,
            exec: false,
            logs: true,
            objects: true,
            reveal: true,
          },
          problems: [],
          otherPods: [expect.objectContaining({ name: 'job-x' })],
          workloads: [
            {
              // The other cluster is not allowed.
              cluster: 'main',
              namespace: 'pay',
              kind: 'Deployment',
              name: 'web',
              desired: 1,
              ready: 1,
              updated: 1,
              rollout: 'complete',
              pods: [
                {
                  cluster: 'main',
                  namespace: 'pay',
                  name: 'web-2-a',
                  state: 'running',
                  isOutdated: false,
                  createdAt: '2026-01-01T00:00:00Z',
                  node: 'node-1',
                  initContainers: [],
                  containers: [
                    {
                      name: 'main',
                      image: 'nginx',
                      status: 'Running',
                      isRunning: true,
                      isReady: true,
                      restarts: 0,
                    },
                  ],
                },
              ],
            },
          ],
        },
      ]);
    });

    it('leaves out what is in other namespaces', async () => {
      objects.deployments[0].metadata.namespace = 'elsewhere';
      objects.pods[2].metadata.namespace = 'elsewhere';
      const [web] = (await list()).body.components;
      expect(web.workloads).toEqual([]);
      expect(web.otherPods.map((p: any) => p.name)).toEqual(['web-2-a']);
    });

    it.each([
      ['foreign', 403, 'allowedNamespaces'],
      ['stolen', 403, 'allowedNamespaces'],
      ['no-namespace', 404, 'kubernetes-namespace'],
      ['plain', 404, 'kubernetes-id'],
      ['nope', 404, 'not found'],
    ])('refuses %s', async (name, status, message) => {
      const all = [await list(name), await restart({}, name)];
      for (const res of all) {
        expect(res.status).toBe(status);
        expect(res.body.error.message).toContain(message);
      }
      expect(reads).toEqual([]);
      expect(patches).toEqual([]);
    });

    it('groups a system by component', async () => {
      denied.add(`restart component:default/api`);
      const { components } = (await list('shop', 'system')).body;
      expect(components.map((c: any) => [c.title, c.can.restart])).toEqual([
        ['api', false],
        ['stolen', true],
        ['web', true],
      ]);
      expect(components[1].workloads).toEqual([]);
      expect(components[1].problems[0]).toContain('allowedNamespaces');
      expect(components[2].workloads[0].pods).toHaveLength(1);
      expect((await list('empty', 'system')).body).toEqual({
        components: [],
        cli: [],
      });
    });

    it('needs permission for each component', async () => {
      denied.add(`read ${WEB}`);
      expect((await list()).status).toBe(403);
      const { components } = (await list('shop', 'system')).body;
      expect(components.map((c: any) => c.title)).toEqual(['api', 'stolen']);
    });

    it('only accepts users', async () => {
      const anonymous = await list().set(
        'Authorization',
        mockCredentials.none.header(),
      );
      const service = await list().set(
        'Authorization',
        mockCredentials.service.header(),
      );
      expect([anonymous.status, service.status]).toEqual([401, 403]);
    });

    it('does not open the core proxy', async () => {
      const res = await request(backend.server)
        .get('/api/kubernetes/proxy/api/v1/pods')
        .set('Backstage-Kubernetes-Cluster', 'main');
      expect(res.status).toBe(403);
      expect(reads).toEqual([]);
    });
  });

  describe('status', () => {
    const waiting = (reason: string) => ({
      phase: 'Pending',
      containerStatuses: [
        { name: 'main', ready: false, state: { waiting: { reason } } },
      ],
    });
    it.each([
      ['running', undefined, {}],
      ['starting', undefined, { status: waiting('ContainerCreating') }],
      ['failing', 'ImagePullBackOff', { status: waiting('ImagePullBackOff') }],
      [
        'failing',
        'Unschedulable',
        {
          status: {
            phase: 'Pending',
            containerStatuses: undefined,
            conditions: [
              {
                type: 'PodScheduled',
                status: 'False',
                reason: 'Unschedulable',
              },
            ],
          },
        },
      ],
      [
        'starting',
        'Not ready',
        {
          status: {
            containerStatuses: [
              { name: 'main', ready: false, state: { running: {} } },
            ],
          },
        },
      ],
      ['completed', undefined, { status: { phase: 'Succeeded' } }],
      [
        'failing',
        'Evicted',
        { status: { phase: 'Failed', reason: 'Evicted' } },
      ],
      [
        'terminating',
        undefined,
        { metadata: { deletionTimestamp: '2026-01-02T00:00:00Z' } },
      ],
    ])('shows a pod as %s (%s)', async (state, reason, extra) => {
      objects.pods = [pod('p', 'web', 'web-2', extra)];
      const [web] = (await list()).body.components;
      expect(web.workloads[0].pods[0].state).toBe(state);
      expect(web.workloads[0].pods[0].reason).toBe(reason);
    });

    it('follows the rollout of a deployment', async () => {
      const rollout = async (status: object, generation = 1) => {
        Object.assign(objects.deployments[0].status, status);
        objects.deployments[0].metadata.generation = generation;
        return (await list()).body.components[0].workloads[0];
      };
      objects.pods.push(pod('web-1-a', 'web', 'web-1'));
      // The status is still the one from before the restart.
      expect((await rollout({}, 2)).rollout).toBe('progressing');
      const running = await rollout({
        observedGeneration: 2,
        updatedReplicas: 1,
        replicas: 2,
      });
      expect(running.rollout).toBe('progressing');
      expect(
        Object.fromEntries(
          running.pods.map((p: any) => [p.name, p.isOutdated]),
        ),
      ).toEqual({ 'web-1-a': true, 'web-2-a': false });
      const conditions = [{ type: 'Progressing', status: 'False' }];
      expect((await rollout({ conditions }, 1)).rollout).toBe('stuck');
      expect((await rollout({ replicas: 1 }, 1)).rollout).toBe('complete');
    });

    it('knows the outdated pods of stateful and daemon sets', async () => {
      const own = (hash: string, generation: string) => ({
        labels: {
          'backstage.io/kubernetes-id': 'web',
          'controller-revision-hash': hash,
          'pod-template-generation': generation,
        },
      });
      objects = {
        statefulsets: [
          {
            metadata: meta('db', 'web', { generation: 2 }),
            spec: { replicas: 2 },
            status: {
              observedGeneration: 2,
              readyReplicas: 2,
              updatedReplicas: 1,
              currentRevision: 'old',
              updateRevision: 'new',
            },
          },
        ],
        daemonsets: [
          {
            metadata: meta('agent', 'web', {
              generation: 2,
              annotations: {
                'deprecated.daemonset.template.generation': '2',
              },
            }),
            spec: {},
            status: {
              observedGeneration: 2,
              desiredNumberScheduled: 2,
              updatedNumberScheduled: 1,
              numberReady: 2,
            },
          },
        ],
        pods: [
          pod('db-0', 'web', 'db', { metadata: own('old', '') }),
          pod('db-1', 'web', 'db', { metadata: own('new', '') }),
          pod('agent-a', 'web', 'agent', { metadata: own('', '1') }),
          pod('agent-b', 'web', 'agent', { metadata: own('', '2') }),
        ],
      };
      const [{ workloads }] = (await list()).body.components;
      expect(
        workloads.map((w: any) => [
          w.kind,
          w.rollout,
          w.updated,
          w.pods.map((p: any) => p.isOutdated),
        ]),
      ).toEqual([
        ['DaemonSet', 'progressing', 1, [true, false]],
        ['StatefulSet', 'progressing', 1, [true, false]],
      ]);
    });
  });

  describe('restarting', () => {
    it.each([
      ['Deployment', 'deployments'],
      ['StatefulSet', 'statefulsets'],
      ['DaemonSet', 'daemonsets'],
    ])('restarts a %s and records it', async (kind, plural) => {
      objects = { [plural]: [{ metadata: meta('web', 'web'), spec: {} }] };
      expect((await restart({ kind })).status).toBe(204);
      expect(patches).toEqual([
        {
          path: `/apis/apps/v1/namespaces/pay/${plural}/web`,
          type: 'application/strategic-merge-patch+json',
          body: {
            spec: {
              template: {
                metadata: {
                  annotations: {
                    'kubectl.kubernetes.io/restartedAt': expect.any(String),
                  },
                },
              },
            },
          },
        },
      ]);
      expect(audited()).toEqual([
        {
          eventId: 'workload-restart',
          severityLevel: 'medium',
          meta: {
            user: 'user:default/mock',
            component: WEB,
            cluster: 'main',
            namespace: 'pay',
            kind,
            name: 'web',
          },
        },
      ]);
      expect(auditEvent.success).toHaveBeenCalled();
    });

    it.each(['read', 'restart'])('needs the %s permission', async name => {
      denied.add(name);
      expect((await restart()).status).toBe(403);
      expect(patches).toEqual([]);
    });

    it('refuses what does not belong to the component', async () => {
      for (const body of [
        { name: 'api' },
        { cluster: 'other' },
        { kind: 'StatefulSet' },
        { name: '../pods/web' },
      ]) {
        expect((await restart(body)).status).toBe(404);
      }
      expect((await restart({ kind: 'Pod' })).status).toBe(400);
      expect((await restart({}, 'shop')).status).toBe(404);
      expect(patches).toEqual([]);
    });

    it('explains why a restart would do nothing', async () => {
      objects.deployments = [deployment('web', 'web', { paused: true })];
      objects.daemonsets = [
        {
          metadata: meta('web', 'web'),
          spec: { updateStrategy: { type: 'OnDelete' } },
        },
      ];
      const paused = await restart();
      expect(paused.status).toBe(409);
      expect(paused.body.error.message).toContain('paused');
      const onDelete = await restart({ kind: 'DaemonSet' });
      expect(onDelete.status).toBe(409);
      expect(onDelete.body.error.message).toContain('OnDelete');
      expect(patches).toEqual([]);
    });

    it('passes on why the cluster refused', async () => {
      patchStatus = 403;
      const res = await restart();
      expect(res.status).toBe(503);
      expect(res.body.error.message).toContain('no patching');
      expect(auditEvent.fail).toHaveBeenCalled();
    });
  });

  describe('logs', () => {
    const target = { cluster: 'main', pod: 'web-2-a', container: 'main' };
    const read = (query: object = {}, name = 'web') =>
      request(backend.server)
        .get(`/api/kubernetes/workloads/component/default/${name}/logs`)
        .query({ ...target, ...query });
    /** Follows a log like a browser that accepts compressed answers. */
    const follow = async (to = backend) => {
      const { port } = to.server.address() as AddressInfo;
      const query = new URLSearchParams({ ...target, follow: 'true' });
      const response = await new Promise<IncomingMessage>((resolve, reject) =>
        get(
          `http://127.0.0.1:${port}/api/kubernetes/workloads/component/default/web/logs?${query}`,
          { headers: { 'Accept-Encoding': 'gzip' } },
          resolve,
        ).on('error', reject),
      );
      const result = { response, text: '', isEnded: false, isBroken: false };
      response.on('data', data => {
        result.text += data;
      });
      response.on('end', () => {
        result.isEnded = true;
      });
      response.on('error', () => {
        result.isBroken = true;
      });
      return result;
    };

    it('returns the latest lines and records it', async () => {
      const res = await read({ previous: 'true' });
      expect(res.status).toBe(200);
      expect(res.text).toBe('first\nlast\n');
      expect(res.headers['content-type']).toContain('text/plain');
      expect(logs[0].url.pathname).toBe(
        '/api/v1/namespaces/pay/pods/web-2-a/log',
      );
      expect(Object.fromEntries(logs[0].url.searchParams)).toEqual({
        container: 'main',
        previous: 'true',
        follow: 'false',
        tailLines: '1000',
      });
      expect(audited()).toEqual([
        {
          eventId: 'pod-logs-read',
          severityLevel: 'low',
          meta: {
            user: 'user:default/mock',
            component: WEB,
            cluster: 'main',
            namespace: 'pay',
            pod: 'web-2-a',
            container: 'main',
            previous: true,
          },
        },
      ]);
    });

    it('includes init containers, which have no terminal', async () => {
      objects.pods[0].spec.initContainers = [{ name: 'setup', image: 'x' }];
      const [web] = (await list()).body.components;
      expect(web.workloads[0].pods[0].initContainers).toEqual([
        expect.objectContaining({ name: 'setup', isRunning: false }),
      ]);
      expect((await read({ container: 'setup' })).status).toBe(200);
    });

    it('sends each line at once, and stops when the browser leaves', async () => {
      const log = await follow();
      await waitFor(() => log.text === 'first\n');
      logs[0].res.write('second\n');
      await waitFor(() => log.text === 'first\nsecond\n');
      expect(logs[0].isClosed).toBe(false);
      log.response.destroy();
      await waitFor(() => logs[0].isClosed);
    });

    it('tells the end of a log from a lost connection', async () => {
      const ended = await follow();
      logs[0].res.end();
      await waitFor(() => ended.isEnded);
      const lost = await follow();
      await waitFor(() => lost.text !== '');
      logs[1].res.destroy();
      await waitFor(() => lost.isBroken);
      expect(lost.isEnded).toBe(false);
    });

    it('ends after the maximum time', async () => {
      const limited = await start(cluster, {
        maxDuration: { milliseconds: 300 },
      });
      const log = await follow(limited);
      await waitFor(() => log.isEnded);
      expect(log.text).toBe('first\n');
      await waitFor(() => logs[0].isClosed);
      await limited.stop();
    });

    it.each(['read', 'logs'])('needs the %s permission', async name => {
      denied.add(name);
      expect((await read()).status).toBe(403);
      expect(logs).toEqual([]);
    });

    it('refuses what does not belong to the component', async () => {
      for (const query of [
        { pod: 'api-2-a' },
        { pod: '../../secrets/x' },
        { container: 'x' },
        { cluster: 'other' },
      ]) {
        expect((await read(query)).status).toBe(404);
      }
      expect((await read({}, 'foreign')).status).toBe(403);
      expect((await read({ follow: 'maybe' })).status).toBe(400);
      expect(logs).toEqual([]);
    });

    it('passes on why there is no log', async () => {
      logStatus = 400;
      const res = await read();
      expect(res.status).toBe(503);
      expect(res.body.error.message).toContain('waiting to start');
      expect(auditEvent.fail).toHaveBeenCalled();
    });
  });

  describe('objects', () => {
    const PLAIN = 'hunter2-plain';
    const ENCODED = Buffer.from(PLAIN).toString('base64');
    const secret = (name: string, app: string) => ({
      metadata: meta(name, app, {
        managedFields: [{ manager: 'helm' }],
        annotations: {
          note: 'kept',
          'kubectl.kubernetes.io/last-applied-configuration': `{"data":{"password":"${ENCODED}"}}`,
        },
      }),
      type: 'Opaque',
      data: { password: ENCODED, keystore: '/wD/' },
    });
    beforeEach(() => {
      objects.services = [
        {
          kind: 'Service',
          metadata: meta('web', 'web', { managedFields: [{ manager: 'x' }] }),
          spec: { ports: [{ port: 80 }] },
        },
        { kind: 'Service', metadata: meta('api', 'api') },
        {
          kind: 'Service',
          metadata: meta('moved', 'web', { namespace: 'elsewhere' }),
        },
      ];
      objects.secrets = [secret('web', 'web'), secret('api', 'api')];
    });
    const base = (name: string) =>
      `/api/kubernetes/workloads/component/default/${name}`;
    const all = (name = 'web') =>
      request(backend.server).get(`${base(name)}/objects`);
    const service = {
      cluster: 'main',
      apiVersion: 'v1',
      plural: 'services',
      name: 'web',
    };
    const yaml = (query: object = {}, name = 'web') =>
      request(backend.server)
        .get(`${base(name)}/object`)
        .query({ ...service, ...query });
    const reveal = (body: object = {}, name = 'web') =>
      request(backend.server)
        .post(`${base(name)}/secrets/reveal`)
        .send({ cluster: 'main', name: 'web', ...body });

    it('lists what has the label of the component', async () => {
      const res = await all();
      expect(res.status).toBe(200);
      expect(res.body).toEqual({
        problems: [],
        objects: [
          expect.objectContaining({ plural: 'replicasets', name: 'web-1' }),
          expect.objectContaining({ plural: 'replicasets', name: 'web-2' }),
          expect.objectContaining({ kind: 'Secret', name: 'web' }),
          {
            ...service,
            kind: 'Service',
            createdAt: '2026-01-01T00:00:00Z',
          },
        ],
      });
      expect(res.text).not.toContain(ENCODED);
    });

    it('does not load them with the workloads', async () => {
      await list();
      expect(reads.some(path => path.endsWith('/services'))).toBe(false);
    });

    it('shows the rest if the cluster refuses a type', async () => {
      refusedTypes = ['secrets'];
      const { body } = await all();
      expect(body.problems).toEqual([
        "Cluster 'main' did not return: secrets (403)",
      ]);
      expect(body.objects.map((o: any) => o.plural)).toContain('services');
    });

    it('uses the types from the config', async () => {
      const custom = await start(cluster, undefined, {
        objectTypes: [{ apiVersion: 'example.com/v1', plural: 'widgets' }],
      });
      objects.widgets = [{ kind: 'Widget', metadata: meta('w', 'web') }];
      const res = await request(custom.server).get(`${base('web')}/objects`);
      expect(res.body.objects).toEqual([
        {
          cluster: 'main',
          apiVersion: 'example.com/v1',
          plural: 'widgets',
          kind: 'Widget',
          name: 'w',
          createdAt: '2026-01-01T00:00:00Z',
        },
      ]);
      expect(reads).toContain('/example.com/namespaces/pay/widgets');
      await custom.stop();
    });

    it('returns YAML', async () => {
      const res = await yaml();
      expect(res.status).toBe(200);
      expect(res.body.yaml).toMatch(
        /^apiVersion: v1\nkind: Service\nmetadata:/,
      );
      expect(res.body.yaml).toContain('port: 80');
      expect(res.body.yaml).not.toContain('managedFields');
      const pods = await yaml({ plural: 'pods', name: 'web-2-a' });
      expect(pods.body.yaml).toContain('nodeName: node-1');
    });

    it('masks the values of secrets everywhere', async () => {
      const res = await yaml({ plural: 'secrets' });
      expect(res.body.yaml).toContain('password: "***"');
      expect(res.body.yaml).toContain('note: kept');
      expect(res.text).not.toContain(ENCODED);
      expect(res.text).not.toContain(PLAIN);
    });

    it('reveals the values of one secret and records it', async () => {
      const res = await reveal();
      expect(res.status).toBe(200);
      expect(res.headers['cache-control']).toBe('no-store');
      expect(res.body).toEqual({
        values: [
          { key: 'password', value: PLAIN, bytes: PLAIN.length },
          { key: 'keystore', bytes: 3 },
        ],
      });
      expect(audited()).toEqual([
        {
          eventId: 'secret-reveal',
          severityLevel: 'high',
          meta: {
            user: 'user:default/mock',
            component: WEB,
            cluster: 'main',
            namespace: 'pay',
            name: 'web',
          },
        },
      ]);
    });

    it.each(['read', 'objects'])('needs the %s permission', async name => {
      denied.add(name);
      const statuses = [await all(), await yaml(), await reveal()].map(
        res => res.status,
      );
      expect(statuses).toEqual([403, 403, 403]);
      expect(reads).toEqual([]);
    });

    it('needs another permission to reveal', async () => {
      denied.add('reveal');
      expect((await yaml({ plural: 'secrets' })).status).toBe(200);
      expect((await reveal()).status).toBe(403);
      expect(audited()).toEqual([]);
    });

    it('refuses what does not belong to the component', async () => {
      for (const query of [
        { name: 'api' },
        { name: 'moved' },
        { cluster: 'other' },
        { plural: 'nodes' },
        { apiVersion: 'v2' },
        { plural: 'pods', name: 'api-2-a' },
      ]) {
        expect((await yaml(query)).status).toBe(404);
      }
      for (const body of [{ name: 'api' }, { cluster: 'other' }]) {
        expect((await reveal(body)).status).toBe(404);
      }
      for (const name of ['foreign', 'stolen']) {
        expect((await all(name)).status).toBe(403);
        expect((await yaml({}, name)).status).toBe(403);
        expect((await reveal({}, name)).status).toBe(403);
      }
      expect(audited()).toEqual([]);
    });
  });

  describe('terminal', () => {
    const connect = (
      target: object = {},
      {
        token = mockCredentials.user.token(),
        to = backend,
      }: { token?: string; to?: typeof backend } = {},
    ) => {
      const query = new URLSearchParams({
        entityRef: WEB,
        cluster: 'main',
        pod: 'web-2-a',
        container: 'main',
        ...target,
      });
      const { port } = to.server.address() as AddressInfo;
      const socket = new WebSocket(
        `ws://127.0.0.1:${port}/api/kubernetes/workloads/exec?${query}`,
        token ? [token] : [],
      );
      const result = {
        socket,
        output: '',
        messages: [] as any[],
        isClosed: false,
        status: 0,
      };
      socket.on('message', (data, isBinary) => {
        if (isBinary) result.output += data;
        else result.messages.push(JSON.parse(String(data)));
      });
      socket.on('unexpected-response', (_, res) => {
        result.status = res.statusCode ?? 0;
        socket.terminate();
      });
      socket.on('error', () => {});
      socket.on('close', () => {
        result.isClosed = true;
      });
      return result;
    };
    const ready = async (to = backend) => {
      const terminal = connect({}, { to });
      await waitFor(() => terminal.messages.length > 0);
      expect(terminal.messages).toEqual([{ type: 'ready' }]);
      return terminal;
    };
    const received = () => Buffer.concat(shells[0].received).toString();

    it('connects to a shell and records it', async () => {
      const terminal = await ready();
      await waitFor(() => terminal.output === '$ ');
      const { url, received: frames, socket } = shells[0];
      expect(url.pathname).toBe('/api/v1/namespaces/pay/pods/web-2-a/exec');
      expect(url.searchParams.get('container')).toBe('main');
      expect(url.searchParams.getAll('command')[0]).toBe('/bin/sh');

      terminal.socket.send(
        JSON.stringify({ type: 'resize', cols: 100, rows: 30 }),
      );
      terminal.socket.send(Buffer.from('ls ü\r'));
      await waitFor(() => frames.length === 2);
      expect(frames.map(String)).toEqual([
        '\x04{"Width":100,"Height":30}',
        '\x00ls ü\r',
      ]);
      // Text messages never reach the shell.
      terminal.socket.send('rm -rf /');
      terminal.socket.send('{"type":"resize","cols":-1,"rows":"x"}');

      socket.send(Buffer.from('\x03{"status":"Success"}'));
      await waitFor(() => terminal.isClosed);
      expect(terminal.messages.at(-1)).toEqual({
        type: 'end',
        message: 'The shell has ended',
        isError: false,
      });
      expect(received()).not.toContain('rm');
      const common = {
        user: 'user:default/mock',
        component: WEB,
        cluster: 'main',
        namespace: 'pay',
        pod: 'web-2-a',
        container: 'main',
      };
      expect(audited()).toEqual([
        { eventId: 'pod-exec-start', severityLevel: 'high', meta: common },
        {
          eventId: 'pod-exec-end',
          severityLevel: 'high',
          meta: { ...common, reason: 'The shell has ended', seconds: 0 },
        },
      ]);
    });

    it('ends the shell when the browser leaves', async () => {
      const terminal = await ready();
      terminal.socket.terminate();
      await waitFor(() => shells[0].socket.readyState === WebSocket.CLOSED);
      expect(received()).toBe('\x00\x03\x00\x04');
      await waitFor(() => audited().length === 2);
    });

    it('passes on large output completely', async () => {
      const terminal = await ready();
      const line = Buffer.concat([Buffer.from([1]), Buffer.alloc(65536, 'x')]);
      for (let i = 0; i < 100; i++) shells[0].socket.send(line);
      const expected = 2 + 100 * 65536;
      await waitFor(() => terminal.output.length >= expected);
      expect(terminal.output).toHaveLength(expected);
    });

    it('explains why there is no shell', async () => {
      const terminal = await ready();
      const status = {
        status: 'Failure',
        reason: 'InternalError',
        message: 'exec: "/bin/sh": stat /bin/sh: no such file or directory',
      };
      shells[0].socket.send(Buffer.from(`\x03${JSON.stringify(status)}`));
      await waitFor(() => terminal.isClosed);
      expect(terminal.messages.at(-1)).toMatchObject({
        message: 'This container has no shell',
        isError: true,
      });
    });

    it.each([
      ['read', {}, 'not allowed'],
      ['exec', {}, 'not allowed'],
      ['', { pod: 'api-2-a' }, 'not found'],
      ['', { pod: '../../secrets' }, 'not found'],
      ['', { container: 'x' }, 'not found'],
      ['', { cluster: 'other' }, 'not found'],
      ['', { entityRef: 'component:default/foreign' }, 'allowedNamespaces'],
      ['', { entityRef: 'component:default/stolen' }, 'allowedNamespaces'],
      ['', { entityRef: 'system:default/shop' }, 'not a Component'],
      ['', { pod: '' }, 'Invalid request'],
    ])('refuses (without %s) %j', async (deny, target, message) => {
      denied.add(deny);
      const terminal = connect(target);
      await waitFor(() => terminal.isClosed);
      expect(terminal.messages).toEqual([
        {
          type: 'end',
          isError: true,
          message: expect.stringContaining(message),
        },
      ]);
      expect(shells).toEqual([]);
    });

    it('only accepts users', async () => {
      const refused = [
        connect({}, { token: '' }),
        connect({}, { token: mockCredentials.user.invalidToken() }),
        connect({}, { token: mockCredentials.service.token() }),
      ];
      await waitFor(() => refused.every(terminal => terminal.status > 0));
      expect(refused.map(terminal => terminal.status)).toEqual([401, 401, 403]);
      expect(shells).toEqual([]);
    });

    it('refuses containers that are not running', async () => {
      objects.pods[0].status.containerStatuses[0].state = {
        waiting: { reason: 'CrashLoopBackOff' },
      };
      const terminal = connect();
      await waitFor(() => terminal.isClosed);
      expect(terminal.messages[0].message).toContain('is not running');
    });

    it('passes on why the cluster refused', async () => {
      refuseShell = true;
      const terminal = connect();
      await waitFor(() => terminal.isClosed);
      expect(terminal.messages[0].message).toContain('forbidden');
      expect(auditEvent.fail).toHaveBeenCalled();
    });

    it.each([
      ['idleTimeout', 'without input'],
      ['maxDuration', 'maximum'],
    ])('ends after the %s', async (key, message) => {
      const limited = await start(cluster, { [key]: { milliseconds: 400 } });
      const terminal = await ready(limited);
      const startedAt = Date.now();
      // Typing keeps a terminal open, but not longer than the maximum.
      const typing = setInterval(() => {
        if (Date.now() - startedAt < 600)
          terminal.socket.send(Buffer.from('x'));
      }, 50);
      await waitFor(() => terminal.isClosed);
      clearInterval(typing);
      const duration = Date.now() - startedAt;
      expect(duration > 800).toBe(key === 'idleTimeout');
      expect(terminal.messages.at(-1).message).toContain(message);
      await limited.stop();
    });
  });

  describe('kubectl and k9s', () => {
    const cli = { namespace: 'terminals' };
    let withCli: typeof backend;
    let removeOld: () => Promise<void>;
    beforeAll(async () => {
      scheduler.scheduleTask.mockReset().mockResolvedValue(undefined);
      withCli = await start(cluster, undefined, { cli });
      removeOld = scheduler.scheduleTask.mock.calls[0][0].fn as any;
    });

    const connect = (target: object = {}, to = withCli) => {
      const query = new URLSearchParams({
        entityRef: WEB,
        cluster: 'main',
        tool: 'kubectl',
        ...target,
      });
      const { port } = to.server.address() as AddressInfo;
      const socket = new WebSocket(
        `ws://127.0.0.1:${port}/api/kubernetes/workloads/cli?${query}`,
        [mockCredentials.user.token()],
      );
      const result = { socket, messages: [] as any[], isClosed: false };
      socket.on('message', (data, isBinary) => {
        if (!isBinary) result.messages.push(JSON.parse(String(data)));
      });
      socket.on('error', () => {});
      socket.on('close', () => {
        result.isClosed = true;
      });
      return result;
    };
    const ready = async (target: object = {}, to = withCli) => {
      const terminal = connect(target, to);
      await waitFor(() => terminal.messages.length > 0);
      expect(terminal.messages).toEqual([{ type: 'ready' }]);
      return terminal;
    };
    const access = async (name: string, kind: string, to = withCli) =>
      (
        await request(to.server).get(
          `/api/kubernetes/workloads/${kind}/default/${name}`,
        )
      ).body.cli;
    const command = () => shells[0].url.searchParams.getAll('command')[2];

    it('says what the user can reach', async () => {
      const at = (level: string) => [
        { cluster: 'main', namespaces: [{ namespace: 'pay', level }] },
      ];
      expect(await access('web', 'component')).toEqual(at('edit'));
      denied.add('kubectl-edit');
      expect(await access('shop', 'system')).toEqual(at('view'));
      denied.add(`kubectl-view ${WEB}`);
      expect(await access('web', 'component')).toEqual([]);
      // The other component of the system is in the same namespace.
      expect(await access('shop', 'system')).toEqual(at('view'));
      denied.add('kubectl-view');
      expect(await access('shop', 'system')).toEqual([]);
    });

    it('runs in a pod with tokens for the namespaces only', async () => {
      const terminal = await ready();
      expect(tokenRequests.map(r => r.account)).toEqual(['pay-edit']);
      const [secret, terminalPod] = [...cliObjects.values()];
      const { name, uid } = secret.metadata;
      expect(tokenRequests[0].body.spec).toEqual({
        expirationSeconds: 3690,
        boundObjectRef: { apiVersion: 'v1', kind: 'Secret', name, uid },
      });
      const kubeconfig = parse(secret.stringData.config);
      expect(kubeconfig['current-context']).toBe('pay');
      expect(kubeconfig.contexts).toEqual([
        {
          name: 'pay',
          context: { cluster: 'main', user: 'pay', namespace: 'pay' },
        },
      ]);
      expect(kubeconfig.users).toEqual([
        { name: 'pay', user: { token: 'token-of-pay-edit' } },
      ]);
      expect(terminalPod.spec).toMatchObject({
        automountServiceAccountToken: false,
        activeDeadlineSeconds: 3690,
        securityContext: { runAsNonRoot: true },
      });
      expect(shells[0].url.pathname).toBe(
        `/api/v1/namespaces/terminals/pods/${name}/exec`,
      );
      expect(command()).toContain('PATH="$HOME/bin"');

      shells[0].socket.send(Buffer.from('\x03{"status":"Success"}'));
      await waitFor(() => terminal.isClosed);
      expect(terminal.messages.at(-1).message).toBe('The session has ended');
      await waitFor(() => cliObjects.size === 0 && audited().length === 2);
      const common = {
        user: 'user:default/mock',
        entity: WEB,
        tool: 'kubectl',
        cluster: 'main',
        namespaces: [{ namespace: 'pay', level: 'edit' }],
      };
      expect(audited()).toEqual([
        {
          eventId: 'kubectl-session-start',
          severityLevel: 'high',
          meta: common,
        },
        {
          eventId: 'kubectl-session-end',
          severityLevel: 'high',
          meta: { ...common, reason: 'The session has ended', seconds: 0 },
        },
      ]);
    });

    it('only looks without permission to edit', async () => {
      denied.add('kubectl-edit');
      await ready({ entityRef: 'system:default/shop', tool: 'k9s' });
      expect(tokenRequests.map(r => r.account)).toEqual(['pay-view']);
      expect(command()).toMatch(/exec k9s --readonly$/);
    });

    it('lets k9s change things with permission to edit', async () => {
      await ready({ tool: 'k9s' });
      expect(command()).toMatch(/exec k9s$/);
    });

    it.each([
      ['read', {}, 'not allowed'],
      ['kubectl', {}, 'not allowed'],
      ['', { cluster: 'other' }, 'not allowed'],
      ['', { cluster: 'x' }, 'not allowed'],
      ['', { entityRef: 'component:default/foreign' }, 'not allowed'],
      ['', { entityRef: 'component:default/stolen' }, 'not allowed'],
      ['', { entityRef: 'system:default/empty' }, 'not allowed'],
      ['', { entityRef: 'component:default/nope' }, 'not found'],
      ['', { tool: 'bash' }, 'Invalid request'],
    ])('refuses (without %s) %j', async (deny, target, message) => {
      denied.add(deny);
      if (deny === 'kubectl') denied.add('kubectl-view').add('kubectl-edit');
      const terminal = connect(target);
      await waitFor(() => terminal.isClosed);
      expect(terminal.messages).toEqual([
        {
          type: 'end',
          isError: true,
          message: expect.stringContaining(message),
        },
      ]);
      expect(cliObjects.size).toBe(0);
      expect(tokenRequests).toEqual([]);
      expect(shells).toEqual([]);
    });

    it('is off without config', async () => {
      expect(await access('web', 'component', backend)).toEqual([]);
      const terminal = connect({}, backend);
      let isRefused = false;
      terminal.socket.on('unexpected-response', () => {
        isRefused = true;
        terminal.socket.terminate();
      });
      await waitFor(() => terminal.isClosed || isRefused);
      expect(terminal.messages).toEqual([]);
      expect(cliObjects.size).toBe(0);
    });

    it('is only for the clusters in the config', async () => {
      const limited = await start(cluster, undefined, {
        cli: { ...cli, clusters: ['other'] },
      });
      expect(await access('web', 'component', limited)).toEqual([]);
      await limited.stop();
    });

    it.each([
      ['serviceaccounts', 'pay-edit'],
      ['pods', 'no pods'],
      ['shell', 'forbidden'],
      ['image', 'ErrImagePull'],
    ])('leaves nothing behind without %s', async (problem, message) => {
      if (problem === 'shell') refuseShell = true;
      else if (problem === 'image') {
        podState = { waiting: { reason: 'ErrImagePull' } };
      } else refusedCli = problem;
      const terminal = connect();
      await waitFor(() => terminal.isClosed);
      expect(terminal.messages[0].message).toContain(message);
      refusedCli = undefined;
      expect([...cliObjects.keys()]).toEqual([]);
      expect(auditEvent.fail).toHaveBeenCalled();
    });

    it('leaves nothing behind when the browser leaves', async () => {
      const open = await ready();
      open.socket.terminate();
      await waitFor(() => cliObjects.size === 0);
      expect(shells).toHaveLength(1);

      // Also while the pod is still starting
      podState = { waiting: { reason: 'ContainerCreating' } };
      const starting = connect();
      await waitFor(() => cliObjects.size === 2);
      starting.socket.terminate();
      podState = { running: {} };
      await waitFor(() => cliObjects.size === 0);
    });

    it('ends after the maximum time', async () => {
      const limited = await start(
        cluster,
        { maxDuration: { milliseconds: 300 } },
        { cli },
      );
      const terminal = await ready({}, limited);
      await waitFor(() => terminal.isClosed);
      expect(terminal.messages.at(-1).message).toContain('maximum');
      await waitFor(() => cliObjects.size === 0);
      await limited.stop();
    });

    it('limits the terminals of each user', async () => {
      await ready();
      await ready();
      const third = connect();
      await waitFor(() => third.isClosed);
      expect(third.messages[0].message).toContain('already have 2');
      expect(cliObjects.size).toBe(4);
    });

    it('removes old terminals and nothing else', async () => {
      await ready();
      const labels = { 'app.kubernetes.io/managed-by': 'backstage-terminals' };
      const creationTimestamp = '2026-01-01T00:00:00Z';
      const add = (path: string, metadata: object) =>
        cliObjects.set(path, {
          metadata: {
            name: path.split('/')[1],
            labels: {},
            creationTimestamp,
            ...metadata,
          },
        });
      add('secrets/old', { labels });
      add('pods/old', { labels });
      add('secrets/unrelated', {});
      await removeOld();
      const left = [...cliObjects.keys()];
      expect(left).toHaveLength(3);
      expect(left).toContain('secrets/unrelated');
      expect(left).not.toContain('pods/old');
    });

    it('ends terminals when the backend stops', async () => {
      const other = await start(cluster, undefined, { cli });
      await ready({}, other);
      expect(cliObjects.size).toBe(2);
      await other.stop();
      expect(cliObjects.size).toBe(0);
    });
  });
});

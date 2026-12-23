import { mockServices, startTestBackend } from '@backstage/backend-test-utils';
import { catalogServiceMock } from '@backstage/plugin-catalog-node/testUtils';
import { AuthorizeResult } from '@backstage/plugin-permission-common';
import request from 'supertest';
import { helmValuesPlugin } from './plugin';

const system = (name: string, project?: string) => ({
  apiVersion: 'backstage.io/v1alpha1',
  kind: 'System',
  metadata: {
    name,
    namespace: 'default',
    annotations: project
      ? {
          'helm-values/config-url': `https://gitlab.example.com/${project}/-/blob/main/.backstage/helm-values.yaml`,
        }
      : undefined,
  },
  spec: { owner: 'team' },
});

const config = `
version: 1
system: system:default/payments
files:
  - path: prod/values.yaml
    argocd: { instance: primary, app: payments-prod }
    keys:
      - { path: [replicaCount], type: integer, minimum: 1, maximum: 5 }
      - { path: [image, tag], type: string }
  - path: test/values.yaml
    argocd: { instance: primary, app: payments-test }
    keys:
      - { path: [replicaCount], type: integer }
`;

const files: Record<string, string> = {
  '.backstage/helm-values.yaml': config,
  'prod/values.yaml': 'replicaCount: 2 # two\nimage:\n  tag: v1\n',
  'test/values.yaml': 'replicaCount: 1\n',
};

const realFetch = global.fetch;

function mockGitLab() {
  return jest
    .spyOn(global, 'fetch')
    .mockImplementation(async (input: any, init?: any) => {
      const url = new URL(String(input.url ?? input));
      if (url.host !== 'gitlab.example.com') return realFetch(input, init);
      const [, project, rest] = url.pathname.match(
        /^\/api\/v4\/projects\/([^/]+)\/repository\/(.*)$/,
      )!;
      expect(decodeURIComponent(project)).toBe('group/sub/payments');
      if (rest === 'branches/main') {
        return Response.json({ commit: { id: 'abc' } });
      }
      const path = decodeURIComponent(rest.match(/^files\/(.*)\/raw$/)![1]);
      expect(url.searchParams.get('ref')).toBe('abc');
      return path in files
        ? new Response(files[path])
        : new Response('', { status: 404 });
    });
}

describe('helm-values plugin', () => {
  // The user may change `payments` and `impostor`, but not `billing`.
  const authorize = jest.fn(
    async (requests: any[]): Promise<any[]> =>
      requests.map(r => ({
        result:
          r.permission.name === 'helm-values.entity.update' &&
          r.resourceRef !== 'system:default/billing'
            ? AuthorizeResult.ALLOW
            : AuthorizeResult.DENY,
      })),
  );
  let server: Awaited<ReturnType<typeof startTestBackend>>['server'];

  beforeAll(async () => {
    const backend = await startTestBackend({
      features: [
        helmValuesPlugin,
        mockServices.permissions.mock({ authorize }).factory,
        mockServices.rootConfig.factory({
          data: {
            integrations: {
              gitlab: [
                {
                  host: 'gitlab.example.com',
                  token: 't',
                  apiBaseUrl: 'https://gitlab.example.com/api/v4',
                },
              ],
            },
          },
        }),
        catalogServiceMock.factory({
          entities: [
            system('payments', 'group/sub/payments'),
            system('billing', 'group/billing'),
            system('impostor', 'group/sub/payments'),
            system('plain'),
          ],
        }),
      ],
    });
    server = backend.server;
  });
  beforeEach(() => {
    mockGitLab();
  });
  afterEach(() => {
    jest.restoreAllMocks();
  });

  const base = '/api/helm-values/systems/default';
  const change = (overrides = {}) => ({
    file: 'prod/values.yaml',
    path: ['replicaCount'],
    oldValue: 2,
    newValue: 3,
    ...overrides,
  });
  const render = (changes: object[], name = 'payments') =>
    request(server).post(`${base}/${name}/render`).send({ changes });

  it('lists only annotated systems that the user may change', async () => {
    const res = await request(server).get('/api/helm-values/systems');
    expect(res.body.items.map((i: any) => i.entityRef)).toEqual([
      'system:default/impostor',
      'system:default/payments',
    ]);
  });

  it('returns the configured keys with their values', async () => {
    const res = await request(server).get(`${base}/payments/values`);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      system: 'system:default/payments',
      commit: 'abc',
      files: [
        { keys: [{ value: 2, maximum: 5 }, { value: 'v1' }] },
        { keys: [{ value: 1 }] },
      ],
    });
  });

  it('denies systems that the user may not change', async () => {
    expect((await request(server).get(`${base}/billing/values`)).status).toBe(
      403,
    );
    expect((await render([change()], 'billing')).status).toBe(403);
  });

  it('denies a system that points to the project of another system', async () => {
    const res = await render([change()], 'impostor');
    expect(res.status).toBe(403);
    expect(res.body.error.message).toContain('belongs to');
  });

  it('returns 404 for unknown and unconfigured systems', async () => {
    for (const name of ['nope', 'plain']) {
      expect((await request(server).get(`${base}/${name}/values`)).status).toBe(
        404,
      );
    }
  });

  it('renders the changed file and only its ArgoCD application', async () => {
    const res = await render([change()]);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      repoUrl: 'gitlab.example.com?owner=group%2Fsub&repo=payments',
      projectUrl: 'https://gitlab.example.com/group/sub/payments',
      targetBranch: 'main',
      baseCommit: 'abc',
      files: [
        {
          path: 'prod/values.yaml',
          content: 'replicaCount: 3 # two\nimage:\n  tag: v1\n',
        },
      ],
      diffs: [
        {
          source: 'Helm values',
          name: 'prod/values.yaml',
          kind: 'changed',
          patch: expect.stringContaining(
            '-replicaCount: 2 # two\n+replicaCount: 3 # two\n image:',
          ),
        },
      ],
      argocdTargets: [{ instance: 'primary', app: 'payments-prod' }],
    });
  });

  it.each([
    ['a key that is not configured', { path: ['image', 'repository'] }, 403],
    ['a file that is not configured', { file: 'other.yaml' }, 403],
    ['a value out of range', { newValue: 6 }, 400],
    ['a value of the wrong type', { newValue: '3' }, 400],
    ['an outdated value', { oldValue: 1 }, 409],
    ['a value that is already set', { newValue: 2 }, 400],
  ])('rejects %s', async (_, overrides, status) => {
    expect((await render([change(overrides)])).status).toBe(status);
  });

  it('rejects duplicate and empty changes', async () => {
    expect((await render([change(), change()])).status).toBe(400);
    expect((await render([])).status).toBe(400);
  });
});

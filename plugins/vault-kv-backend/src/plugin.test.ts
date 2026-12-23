import { mockServices, startTestBackend } from '@backstage/backend-test-utils';
import { catalogServiceMock } from '@backstage/plugin-catalog-node/testUtils';
import { AuthorizeResult } from '@backstage/plugin-permission-common';
import request from 'supertest';
import { vaultKvPlugin } from './plugin';

const TOKEN = 'vault-token';

const component = (
  name: string,
  path?: string,
  { owner = 'team', engine }: { owner?: string; engine?: string } = {},
) => ({
  apiVersion: 'backstage.io/v1alpha1',
  kind: 'Component',
  metadata: {
    name,
    namespace: 'default',
    annotations: {
      ...(path && { 'vault.io/secrets-path': path }),
      ...(engine && { 'vault.io/secrets-engine': engine }),
    },
  },
  spec: { owner },
  relations: [{ type: 'ownedBy', targetRef: `group:default/${owner}` }],
});

type Call = { method: string; path: string; query: any; body: any };
/** `data` is the JSON text, so that large numbers are kept. */
type Version = { data: string; deleted?: string; destroyed?: boolean };
let calls: Call[];
let store: Map<string, Version[]>;
let override: (() => Response | Promise<Response>) | undefined;
const realFetch = global.fetch;

const answer = (status: number, body?: string) =>
  new Response(status === 204 ? null : body, { status });
const missing = () => answer(404, '{"errors":[]}');

/** Behaves like Vault's KV version 2 API. */
function vault({ method, path, query, body }: Call): Response {
  const [, api, rest] = /^\/v1\/secret\/(\w+)\/(.*)$/.exec(path) ?? [];
  if (!api) return answer(404, '{"errors":["no handler for route"]}');
  const key = decodeURIComponent(rest);
  if (query.list) {
    const names = [...store.keys()]
      .filter(k => k.startsWith(key))
      .map(k => k.slice(key.length).replace(/\/.*/, '/'));
    return names.length
      ? answer(200, JSON.stringify({ data: { keys: [...new Set(names)] } }))
      : missing();
  }
  const versions = store.get(key);
  if (method === 'POST' && api === 'data') {
    if (body.options.cas !== (versions?.length ?? 0)) {
      return answer(
        400,
        '{"errors":["check-and-set parameter did not match the current version"]}',
      );
    }
    store.set(key, [...(versions ?? []), { data: JSON.stringify(body.data) }]);
    return answer(200, '{"data":{}}');
  }
  if (!versions) return missing();
  if (api === 'metadata' && method === 'DELETE') {
    store.delete(key);
    return answer(204);
  }
  if (api === 'metadata') {
    return answer(
      200,
      JSON.stringify({
        data: {
          current_version: versions.length,
          custom_metadata: null,
          versions: Object.fromEntries(
            versions.map((v, i) => [
              i + 1,
              {
                created_time: '2026-01-01T00:00:00Z',
                deletion_time: v.deleted ?? '',
                destroyed: Boolean(v.destroyed),
              },
            ]),
          ),
        },
      }),
    );
  }
  if (api === 'data' || api === 'subkeys') {
    const version = versions[Number(query.version) - 1];
    if (!version) return missing();
    if (version.deleted || version.destroyed) {
      return answer(404, '{"data":{"data":null,"metadata":{}}}');
    }
    if (api === 'data') return answer(200, `{"data":{"data":${version.data}}}`);
    const subkeys = Object.fromEntries(
      Object.keys(JSON.parse(version.data)).map(name => [name, null]),
    );
    return answer(200, JSON.stringify({ data: { subkeys } }));
  }
  for (const number of body.versions) {
    const version = versions[number - 1];
    if (api === 'delete') version.deleted = '2026-01-02T00:00:00Z';
    if (api === 'undelete') version.deleted = undefined;
    if (api === 'destroy') version.destroyed = true;
  }
  return answer(204);
}

describe('vault-kv plugin', () => {
  let denied: Set<string>;
  const authorize = jest.fn(
    async (requests: any[]): Promise<any[]> =>
      requests.map(r => ({
        result:
          r.permission.name.startsWith('vault-kv.entity.') &&
          !denied.has(r.permission.name.split('.').pop())
            ? AuthorizeResult.ALLOW
            : AuthorizeResult.DENY,
      })),
  );
  const auditor = mockServices.auditor.mock();
  const auditEvent = { success: jest.fn(), fail: jest.fn() };
  let server: Awaited<ReturnType<typeof startTestBackend>>['server'];

  beforeAll(async () => {
    const backend = await startTestBackend({
      features: [
        vaultKvPlugin,
        auditor.factory,
        mockServices.permissions.mock({ authorize }).factory,
        mockServices.rootConfig.factory({
          data: {
            vault: {
              url: 'https://vault.example.com/',
              token: TOKEN,
              namespace: 'ns',
              allowedPaths: [
                { path: 'apps/pay', owners: ['group:default/team'] },
                { path: 'other/', owners: ['others'] },
                { path: 'apps/pay', engine: 'gone/kv', owners: ['team'] },
              ],
            },
          },
        }),
        catalogServiceMock.factory({
          entities: [
            component('web', 'apps/pay/web'),
            component('whole', 'apps/pay/'),
            component('sibling', 'apps/payments'),
            component('parent', 'apps'),
            component('stolen', 'other'),
            component('foreign', 'apps/pay/web', { owner: 'others' }),
            component('engine', 'apps/pay/web', { engine: 'sys' }),
            component('gone', 'apps/pay/web', { engine: 'gone/kv' }),
            component('traversal', 'apps/pay/../../other'),
            component('engine-traversal', 'apps/pay', { engine: '../sys' }),
            component('plain'),
            { ...component('system', 'apps/pay'), kind: 'System' },
            {
              ...component('shop'),
              kind: 'System',
              relations: [
                ...['web', 'foreign', 'plain', 'hidden'].map(name => ({
                  type: 'hasPart',
                  targetRef: `component:default/${name}`,
                })),
                { type: 'hasPart', targetRef: 'api:default/web' },
              ],
            },
          ],
        }),
      ],
    });
    server = backend.server;
  });
  beforeEach(() => {
    denied = new Set();
    calls = [];
    override = undefined;
    store = new Map<string, Version[]>([
      [
        'apps/pay/web/db',
        [{ data: '{"pw":"old"}' }, { data: '{"pw":"new","user":"ü"}' }],
      ],
      ['apps/pay/web/nested/deep/x', [{ data: '{"a":{"b":1}}' }]],
      ['apps/pay/web/big', [{ data: '{"id":9007199254740993}' }]],
      ['apps/pay/website', [{ data: '{"neighbour":"x"}' }]],
    ]);
    auditEvent.success.mockReset();
    auditEvent.fail.mockReset();
    auditor.createEvent.mockReset();
    auditor.createEvent.mockResolvedValue(auditEvent as any);
    jest.spyOn(global, 'fetch').mockImplementation(async (input, init) => {
      const url = new URL(String((input as any).url ?? input));
      if (url.host !== 'vault.example.com') return realFetch(input, init);
      const headers = new Headers(init?.headers);
      if (
        headers.get('x-vault-token') !== TOKEN ||
        headers.get('x-vault-namespace') !== 'ns'
      ) {
        throw new Error('Wrong Vault token or namespace');
      }
      const call = {
        method: init?.method ?? 'GET',
        path: url.pathname,
        query: Object.fromEntries(url.searchParams),
        body: init?.body && JSON.parse(String(init.body)),
      };
      calls.push(call);
      return override ? override() : vault(call);
    });
  });
  afterEach(() => {
    jest.restoreAllMocks();
  });

  const api = (name = 'web') => `/api/vault-kv/components/default/${name}`;
  const get = (path: string, query: object = {}) =>
    request(server).get(`${api()}${path}`).query(query);
  const post = (path: string, body: object) =>
    request(server).post(`${api()}${path}`).send(body);
  const put = (body: object) =>
    request(server).put(`${api()}/secret`).send(body);
  const destroy = (path: string) =>
    request(server).delete(`${api()}/secret`).query({ path });
  const writes = () => calls.filter(call => call.method !== 'GET');
  const latest = (path = 'apps/pay/web/db') =>
    JSON.parse(store.get(path)!.at(-1)!.data);

  describe('components of a system', () => {
    const list = (name: string) =>
      request(server).get(`/api/vault-kv/systems/default/${name}/components`);

    it('returns those with a folder, and why one cannot be used', async () => {
      denied.add('delete');
      const res = await list('shop');
      expect(res.status).toBe(200);
      expect(res.body.items).toEqual([
        {
          entityRef: 'component:default/foreign',
          title: 'foreign',
          problem: expect.stringContaining('An administrator can allow it'),
        },
        {
          entityRef: 'component:default/web',
          title: 'web',
          info: expect.objectContaining({
            can: expect.objectContaining({ create: true, delete: false }),
          }),
        },
      ]);
    });

    it('gives no access without the read permission', async () => {
      denied.add('read');
      const res = await list('shop');
      expect(res.body.items).toHaveLength(2);
      for (const item of res.body.items) {
        expect(item.info).toBeUndefined();
        expect(item.problem).toContain('not allowed to see');
      }
    });

    it.each(['web', 'nope'])('refuses %s, which is no system', async name => {
      expect((await list(name)).status).toBe(404);
    });
  });

  describe('access', () => {
    it('returns the folder and what the user may do', async () => {
      denied.add('destroy');
      const res = await get('');
      expect(res.status).toBe(200);
      expect(res.body).toEqual({
        entityRef: 'component:default/web',
        engine: 'secret',
        path: 'apps/pay/web/',
        can: {
          reveal: true,
          create: true,
          update: true,
          delete: true,
          destroy: false,
        },
      });
    });

    it.each([
      ['sibling', 403, 'allowedPaths'],
      ['parent', 403, 'allowedPaths'],
      ['stolen', 403, 'allowedPaths'],
      ['foreign', 403, 'allowedPaths'],
      ['engine', 403, 'allowedPaths'],
      ['traversal', 400, 'not allowed as names'],
      ['engine-traversal', 400, 'not allowed as names'],
      ['plain', 404, 'annotation'],
      ['system', 404, 'not found'],
      ['nope', 404, 'not found'],
    ])('refuses %s', async (name, status, message) => {
      const res = await request(server).get(`${api(name)}/secrets`);
      expect(res.status).toBe(status);
      expect(res.body.error.message).toContain(message);
      expect(calls).toEqual([]);
    });

    it('accepts the allowed folder itself', async () => {
      expect((await request(server).get(api('whole'))).status).toBe(200);
    });

    it('tells a missing engine from an empty folder', async () => {
      expect((await request(server).get(`${api('gone')}/secrets`)).status).toBe(
        503,
      );
      const empty = await get('/secrets', { folder: 'no/' });
      expect(empty.body).toEqual({ folders: [], secrets: [] });
    });

    const one = { path: 'db', versions: [1] };
    const requests: [string, () => request.Test][] = [
      ['read', () => get('/secrets')],
      ['read', () => get('/secret', { path: 'db' })],
      ['read', () => get('/fields', { path: 'db', version: 1 })],
      // Everything else needs reading as well.
      ['read', () => post('/versions/delete', one)],
      ['reveal', () => get('/value', { path: 'db', version: 1 })],
      ['create', () => post('/secret', { path: 'n', data: {} })],
      ['update', () => put({ path: 'db', data: {}, currentVersion: 2 })],
      ['reveal', () => put({ path: 'db', data: {}, currentVersion: 2 })],
      [
        'update',
        () =>
          post('/versions/restore', {
            path: 'db',
            version: 1,
            currentVersion: 2,
          }),
      ],
      ['delete', () => post('/versions/delete', one)],
      ['delete', () => post('/versions/undelete', one)],
      ['destroy', () => post('/versions/destroy', one)],
      ['destroy', () => destroy('db')],
    ];
    it.each(requests)('needs the %s permission (%#)', async (name, run) => {
      denied.add(name);
      expect((await run()).status).toBe(403);
      expect(calls).toEqual([]);
      denied.clear();
      expect((await run()).status).toBeLessThan(300);
    });

    it.each(['../website', 'a/../../website', '.', '', '/x', 'a//b', 'a/'])(
      'refuses the path %j',
      async path => {
        const all = [
          await get('/secret', { path }),
          await get('/fields', { path, version: 1 }),
          await get('/value', { path, version: 1 }),
          await post('/secret', { path, data: {} }),
          await put({ path, data: {}, currentVersion: 1 }),
          await post('/versions/restore', {
            path,
            version: 1,
            currentVersion: 1,
          }),
          await post('/versions/destroy', { path, versions: [1] }),
          await destroy(path),
        ];
        expect(all.map(res => res.status)).toEqual(all.map(() => 400));
        expect(calls).toEqual([]);
      },
    );

    it('encodes paths', async () => {
      await get('/secret', { path: '%2e%2e/a?b#c' });
      expect(calls[0].path).toBe(
        '/v1/secret/metadata/apps/pay/web/%252e%252e/a%3Fb%23c',
      );
    });
  });

  describe('reading', () => {
    it('lists folders and secrets', async () => {
      expect((await get('/secrets')).body).toEqual({
        folders: ['nested/'],
        secrets: ['db', 'big'],
      });
      const nested = await get('/secrets', { folder: 'nested/' });
      expect(nested.body).toEqual({ folders: ['nested/deep/'], secrets: [] });
    });

    it('returns the history and keys without values', async () => {
      store.get('apps/pay/web/db')!.push(
        // Versions can be set to expire later.
        { data: '{}', deleted: '2999-01-01T00:00:00Z' },
        { data: '{}', deleted: '2026-01-01T00:00:00Z' },
        { data: '{}', destroyed: true },
      );
      const res = await get('/secret', { path: 'db' });
      expect(res.body.currentVersion).toBe(5);
      expect(res.body.versions.map((v: any) => [v.version, v.state])).toEqual([
        [5, 'destroyed'],
        [4, 'deleted'],
        [3, 'available'],
        [2, 'available'],
        [1, 'available'],
      ]);
      const fields = await get('/fields', { path: 'db', version: 2 });
      expect(fields.body).toEqual({ fields: ['pw', 'user'] });
      expect(calls.some(call => call.path.includes('/data/'))).toBe(false);
      expect(auditor.createEvent).not.toHaveBeenCalled();
      expect((await get('/secret', { path: 'no' })).status).toBe(404);
    });

    it('reveals one version and records it', async () => {
      const res = await get('/value', { path: 'db', version: 1 });
      expect(res.body).toEqual({ path: 'db', version: 1, data: { pw: 'old' } });
      expect(res.headers['cache-control']).toBe('no-store');
      expect(auditor.createEvent).toHaveBeenCalledWith({
        eventId: 'secret-reveal',
        severityLevel: 'medium',
        meta: {
          user: 'user:default/mock',
          component: 'component:default/web',
          engine: 'secret',
          secret: 'apps/pay/web/db',
          version: 1,
        },
      });
      expect(auditEvent.success).toHaveBeenCalled();
    });

    it('has no values for deleted versions', async () => {
      await post('/versions/delete', { path: 'db', versions: [2] });
      const query = { path: 'db', version: 2 };
      expect((await get('/value', query)).status).toBe(404);
      expect((await get('/fields', query)).status).toBe(404);
    });

    it('refuses numbers that would be rounded', async () => {
      const res = await get('/value', { path: 'big', version: 1 });
      expect(res.status).toBe(400);
      expect(res.text).not.toContain('90071992547409');
    });
  });

  describe('writing', () => {
    it('creates secrets, but never overwrites', async () => {
      const data = JSON.parse('{"a":"ü","n":{"x":[1,null]},"__proto__":"p"}');
      const created = await post('/secret', { path: 'new/one', data });
      expect(created.status).toBe(204);
      expect(latest('apps/pay/web/new/one')).toEqual(data);
      expect(Object.keys(latest('apps/pay/web/new/one'))).toContain(
        '__proto__',
      );
      const again = await post('/secret', { path: 'db', data: {} });
      expect(again.status).toBe(409);
      expect(latest()).toMatchObject({ pw: 'new' });
    });

    it('adds a version when editing', async () => {
      const res = await put({
        path: 'db',
        data: { pw: '3' },
        currentVersion: 2,
      });
      expect(res.status).toBe(204);
      expect(store.get('apps/pay/web/db')).toHaveLength(3);
      expect(latest()).toEqual({ pw: '3' });
    });

    it('does not create a secret when editing', async () => {
      const res = await put({ path: 'none', data: {}, currentVersion: 0 });
      expect(res.status).toBe(404);
      expect(writes()).toEqual([]);
    });

    it('refuses to overwrite the change of someone else', async () => {
      const update = await put({ path: 'db', data: {}, currentVersion: 1 });
      const restore = await post('/versions/restore', {
        path: 'db',
        version: 1,
        currentVersion: 1,
      });
      expect([update.status, restore.status]).toEqual([409, 409]);
      expect(store.get('apps/pay/web/db')).toHaveLength(2);
      expect(auditEvent.fail).toHaveBeenCalledTimes(2);
    });

    it('notices a change between checking and saving', async () => {
      const fake = vault;
      let count = 0;
      override = () => {
        const call = calls.at(-1)!;
        count += 1;
        if (count === 2) store.get('apps/pay/web/db')!.push({ data: '{}' });
        return fake(call);
      };
      const res = await put({ path: 'db', data: {}, currentVersion: 2 });
      expect(res.status).toBe(409);
    });

    it.each([[[]], ['text'], [null], [{ '': 'x' }], [{ a: 2 ** 60 }]])(
      'refuses the data %j',
      async data => {
        expect((await post('/secret', { path: 'n', data })).status).toBe(400);
        expect(calls).toEqual([]);
      },
    );

    it('restores an old version without revealing it', async () => {
      denied.add('reveal');
      const res = await post('/versions/restore', {
        path: 'db',
        version: 1,
        currentVersion: 2,
      });
      expect(res.status).toBe(204);
      expect(res.text).toBe('');
      expect(store.get('apps/pay/web/db')).toHaveLength(3);
      expect(latest()).toEqual({ pw: 'old' });
    });

    it('deletes, undeletes and destroys versions', async () => {
      const change = (action: string) =>
        post(`/versions/${action}`, { path: 'db', versions: [1] });
      const [first, second] = store.get('apps/pay/web/db')!;
      expect((await change('delete')).status).toBe(204);
      expect(first.deleted).toBeDefined();
      expect((await change('undelete')).status).toBe(204);
      expect(first.deleted).toBeUndefined();
      expect((await change('destroy')).status).toBe(204);
      expect(first.destroyed).toBe(true);
      expect(second).toEqual({ data: '{"pw":"new","user":"ü"}' });
    });

    it.each([[[]], [[0]], [['1']], [undefined]])(
      'refuses the versions %j',
      async versions => {
        const res = await post('/versions/destroy', { path: 'db', versions });
        expect(res.status).toBe(400);
        expect(calls).toEqual([]);
      },
    );

    it('destroys a secret and nothing next to it', async () => {
      expect((await destroy('db')).status).toBe(204);
      expect([...store.keys()]).toEqual([
        'apps/pay/web/nested/deep/x',
        'apps/pay/web/big',
        'apps/pay/website',
      ]);
    });

    it('audits changes without values', async () => {
      await post('/secret', { path: 'n', data: { pw: 'hunter2' } });
      await put({ path: 'db', data: { pw: 'hunter2' }, currentVersion: 2 });
      const events = auditor.createEvent.mock.calls;
      expect(events.map(([event]) => event.eventId)).toEqual([
        'secret-create',
        'secret-update',
      ]);
      expect(JSON.stringify(events)).not.toContain('hunter2');
    });
  });

  it.each([
    ['is down', () => Promise.reject(new Error(`failed with ${TOKEN}`))],
    ['rejects the token', () => answer(403, `{"errors":["${TOKEN}"]}`)],
    ['fails', () => answer(500, `oops ${TOKEN}`)],
    ['refuses the input', () => answer(400, `{"errors":["${TOKEN}"]}`)],
    ['sends no JSON', () => answer(200, `<html>${TOKEN}`)],
  ])('reports when Vault %s, without details', async (_, respond) => {
    override = respond;
    for (const res of [
      await get('/secrets'),
      await post('/secret', { path: 'n', data: {} }),
      await destroy('db'),
    ]) {
      expect(res.status).toBe(503);
      expect(res.text).not.toContain(TOKEN);
    }
  });
});

it('starts without a token and says so', async () => {
  const { server } = await startTestBackend({
    features: [
      vaultKvPlugin,
      mockServices.permissions.mock({
        authorize: async requests =>
          requests.map(() => ({ result: AuthorizeResult.ALLOW })),
      }).factory,
      mockServices.rootConfig.factory({
        data: { vault: { url: 'https://vault.example.com' } },
      }),
      catalogServiceMock.factory({ entities: [component('web', 'apps/pay')] }),
    ],
  });
  const res = await request(server).get('/api/vault-kv/components/default/web');
  expect(res.status).toBe(503);
  expect(res.body.error.message).toContain('not configured');
});

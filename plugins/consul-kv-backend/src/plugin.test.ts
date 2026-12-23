import { mockServices, startTestBackend } from '@backstage/backend-test-utils';
import { catalogServiceMock } from '@backstage/plugin-catalog-node/testUtils';
import { AuthorizeResult } from '@backstage/plugin-permission-common';
import request from 'supertest';
import { consulKvPlugin } from './plugin';

const TOKEN = 'consul-secret';
const FLAGS = '18446744073709551615';

const component = (name: string, prefix?: string, owner = 'team') => ({
  apiVersion: 'backstage.io/v1alpha1',
  kind: 'Component',
  metadata: {
    name,
    namespace: 'default',
    annotations: prefix ? { 'consul.io/kv-prefix': prefix } : undefined,
  },
  spec: { owner },
  relations: [{ type: 'ownedBy', targetRef: `group:default/${owner}` }],
});

type Call = { method: string; path: string; query: any; body: any };
type Stored = { value: Buffer; index: number };
let calls: Call[];
let store: Map<string, Stored>;
let override: (() => Response | Promise<Response>) | undefined;
const realFetch = global.fetch;

/** Behaves like Consul's KV API. */
function consul({ method, path, query, body }: Call): Response {
  const key = decodeURIComponent(path.replace('/v1/kv/', ''));
  const entry = store.get(key);
  const answer = (value: unknown) => new Response(JSON.stringify(value));
  if (method === 'GET' && 'keys' in query) {
    const found = [...store.keys()]
      .filter(k => k.startsWith(key))
      .map(k => {
        const end = k.indexOf('/', key.length);
        return end === -1 ? k : k.slice(0, end + 1);
      });
    return found.length
      ? answer([...new Set(found)])
      : new Response('', { status: 404 });
  }
  if (method === 'GET') {
    if (!entry) return new Response('', { status: 404 });
    return new Response(
      `[{"LockIndex":0,"Key":${JSON.stringify(key)},"Flags":${FLAGS},` +
        `"Value":${
          entry.value.length ? `"${entry.value.toString('base64')}"` : 'null'
        },"ModifyIndex":${entry.index}}]`,
    );
  }
  if ('recurse' in query) {
    for (const k of store.keys()) if (k.startsWith(key)) store.delete(k);
    return answer(true);
  }
  if (Number(query.cas) !== (entry?.index ?? 0)) return answer(false);
  if (method === 'DELETE') store.delete(key);
  else store.set(key, { value: Buffer.from(body ?? ''), index: 99 });
  return answer(true);
}

describe('consul-kv plugin', () => {
  let denied: Set<string>;
  const authorize = jest.fn(
    async (requests: any[]): Promise<any[]> =>
      requests.map(r => ({
        result:
          r.permission.name.startsWith('consul-kv.entity.') &&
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
        consulKvPlugin,
        auditor.factory,
        mockServices.permissions.mock({ authorize }).factory,
        mockServices.rootConfig.factory({
          data: {
            consul: {
              url: 'https://consul.example.com/',
              token: TOKEN,
              datacenter: 'dc1',
              allowedPrefixes: [
                { prefix: 'apps/pay', owners: ['group:default/team'] },
                { prefix: 'other/', owners: ['others'] },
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
            component('foreign', 'apps/pay/web', 'others'),
            component('traversal', 'apps/pay/../../other'),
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
    const text = (value: string, index: number) => ({
      value: Buffer.from(value),
      index,
    });
    store = new Map([
      ['apps/pay/web/', text('', 1)],
      ['apps/pay/web/config', text('a: ü', 10)],
      ['apps/pay/web/binary', { value: Buffer.from([0xff, 0xfe]), index: 11 }],
      ['apps/pay/web/db/host', text('localhost', 12)],
      ['apps/pay/web/db/deep/x', text('1', 13)],
      ['apps/pay/web/dbx', text('keep', 14)],
      ['apps/pay/website', text('neighbour', 15)],
    ]);
    auditEvent.success.mockReset();
    auditEvent.fail.mockReset();
    auditor.createEvent.mockReset();
    auditor.createEvent.mockResolvedValue(auditEvent as any);
    jest.spyOn(global, 'fetch').mockImplementation(async (input, init) => {
      const url = new URL(String((input as any).url ?? input));
      if (url.host !== 'consul.example.com') return realFetch(input, init);
      if (new Headers(init?.headers).get('x-consul-token') !== TOKEN) {
        throw new Error('Wrong Consul token');
      }
      const call = {
        method: init?.method ?? 'GET',
        path: url.pathname,
        query: Object.fromEntries(url.searchParams),
        body: init?.body,
      };
      calls.push(call);
      return override ? override() : consul(call);
    });
  });
  afterEach(() => {
    jest.restoreAllMocks();
  });

  const api = (name = 'web') => `/api/consul-kv/components/default/${name}`;
  const send = (
    method: 'get' | 'post' | 'put' | 'delete',
    path: string,
    data: { query?: object; body?: object } = {},
  ) =>
    request(server)
      [method](`${api()}${path}`)
      .query(data.query ?? {})
      .send(data.body);
  const writes = () => calls.filter(call => call.method !== 'GET');
  const stored = (key: string) => store.get(key)?.value.toString();

  describe('components of a system', () => {
    const list = (name: string) =>
      request(server).get(`/api/consul-kv/systems/default/${name}/components`);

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
      denied.add('delete');
      const res = await request(server).get(api());
      expect(res.status).toBe(200);
      expect(res.body).toEqual({
        entityRef: 'component:default/web',
        prefix: 'apps/pay/web/',
        can: { create: true, update: true, delete: false },
      });
    });

    it.each([
      ['sibling', 403, 'allowedPrefixes'],
      ['parent', 403, 'allowedPrefixes'],
      ['stolen', 403, 'allowedPrefixes'],
      ['foreign', 403, 'allowedPrefixes'],
      ['traversal', 400, 'not allowed as names'],
      ['plain', 404, 'annotation'],
      ['system', 404, 'not found'],
      ['nope', 404, 'not found'],
    ])('refuses %s', async (name, status, message) => {
      const res = await request(server).get(`${api(name)}/keys`);
      expect(res.status).toBe(status);
      expect(res.body.error.message).toContain(message);
      expect(calls).toEqual([]);
    });

    it('accepts the allowed folder itself', async () => {
      expect((await request(server).get(api('whole'))).status).toBe(200);
    });

    const requests: [string, () => request.Test][] = [
      ['read', () => send('get', '/keys')],
      ['read', () => send('get', '/value', { query: { key: 'config' } })],
      // Writing needs reading as well.
      ['read', () => send('post', '/value', { body: { key: 'n', value: '' } })],
      [
        'create',
        () => send('post', '/value', { body: { key: 'n', value: '' } }),
      ],
      [
        'update',
        () =>
          send('put', '/value', {
            body: { key: 'config', value: '', modifyIndex: 10 },
          }),
      ],
      [
        'delete',
        () =>
          send('delete', '/value', {
            query: { key: 'config', modifyIndex: 10 },
          }),
      ],
      ['delete', () => send('delete', '/folder', { query: { folder: 'db/' } })],
    ];
    it.each(requests)('needs the %s permission (%#)', async (name, run) => {
      denied.add(name);
      expect((await run()).status).toBe(403);
      expect(calls).toEqual([]);
      denied.clear();
      expect((await run()).status).toBeLessThan(300);
    });

    it.each(['../website', 'db/../../website', '.', '', '/x', 'a//b', 'db/'])(
      'refuses the key %j',
      async key => {
        const all = [
          await send('get', '/value', { query: { key } }),
          await send('put', '/value', {
            body: { key, value: '', modifyIndex: 1 },
          }),
          await send('delete', '/value', { query: { key, modifyIndex: 1 } }),
        ];
        expect(all.map(res => res.status)).toEqual([400, 400, 400]);
        expect(calls).toEqual([]);
      },
    );

    it('encodes keys', async () => {
      await send('get', '/value', { query: { key: '%2e%2e/a?b#c' } });
      expect(calls[0].path).toBe('/v1/kv/apps/pay/web/%252e%252e/a%3Fb%23c');
    });
  });

  describe('reading', () => {
    it('lists folders and keys', async () => {
      const root = await send('get', '/keys');
      expect(root.body).toEqual({
        folders: ['db/'],
        keys: ['config', 'binary', 'dbx'],
        incomplete: false,
      });
      const db = await send('get', '/keys', { query: { folder: 'db/' } });
      expect(db.body).toMatchObject({
        folders: ['db/deep/'],
        keys: ['db/host'],
      });
      expect(calls[0].query).toMatchObject({ separator: '/', dc: 'dc1' });
    });

    it('returns nothing for a folder that does not exist', async () => {
      const res = await send('get', '/keys', { query: { folder: 'no/' } });
      expect(res.body).toMatchObject({ folders: [], keys: [] });
    });

    it('tells when Consul hides keys', async () => {
      override = () =>
        new Response('', {
          status: 404,
          headers: { 'X-Consul-Results-Filtered-By-ACLs': 'true' },
        });
      expect((await send('get', '/keys')).body.incomplete).toBe(true);
    });

    it('returns text, and marks everything else', async () => {
      const text = await send('get', '/value', { query: { key: 'config' } });
      expect(text.body).toEqual({
        key: 'config',
        value: 'a: ü',
        modifyIndex: 10,
      });
      expect(text.headers['cache-control']).toBe('no-store');
      const binary = await send('get', '/value', { query: { key: 'binary' } });
      expect(binary.body).toEqual({ key: 'binary', modifyIndex: 11 });
      const none = await send('get', '/value', { query: { key: 'none' } });
      expect(none.status).toBe(404);
    });
  });

  describe('writing', () => {
    it('creates keys and folders, but never overwrites', async () => {
      const create = (key: string, value: string) =>
        send('post', '/value', { body: { key, value } });
      expect((await create('new/key', 'x')).status).toBe(204);
      expect(stored('apps/pay/web/new/key')).toBe('x');
      expect((await create('empty/', '')).status).toBe(204);
      expect(stored('apps/pay/web/empty/')).toBe('');
      expect((await create('folder/', 'x')).status).toBe(400);
      expect((await create('config', 'x')).status).toBe(409);
      expect(stored('apps/pay/web/config')).toBe('a: ü');
    });

    it('updates a key and keeps its flags', async () => {
      const res = await send('put', '/value', {
        body: { key: 'config', value: 'b: 2', modifyIndex: 10 },
      });
      expect(res.status).toBe(204);
      expect(stored('apps/pay/web/config')).toBe('b: 2');
      expect(writes()[0].query).toMatchObject({ cas: '10', flags: FLAGS });
    });

    it('refuses to overwrite the change of someone else', async () => {
      const update = await send('put', '/value', {
        body: { key: 'config', value: 'x', modifyIndex: 9 },
      });
      const remove = await send('delete', '/value', {
        query: { key: 'config', modifyIndex: 9 },
      });
      expect([update.status, remove.status]).toEqual([409, 409]);
      expect(stored('apps/pay/web/config')).toBe('a: ü');
      expect(auditEvent.fail).toHaveBeenCalledTimes(2);
    });

    it('requires a real index', async () => {
      const update = await send('put', '/value', {
        body: { key: 'config', value: 'x', modifyIndex: 0 },
      });
      const remove = await send('delete', '/value', {
        query: { key: 'config', modifyIndex: 0 },
      });
      expect([update.status, remove.status]).toEqual([400, 400]);
      expect(calls).toEqual([]);
    });

    it('does not change values that are not text', async () => {
      const res = await send('put', '/value', {
        body: { key: 'binary', value: 'x', modifyIndex: 11 },
      });
      expect(res.status).toBe(400);
      expect(writes()).toEqual([]);
    });

    it('limits the size in bytes', async () => {
      const create = (value: string) =>
        send('post', '/value', { body: { key: 'big', value } });
      expect((await create('ü'.repeat(256 * 1024 + 1))).status).toBe(400);
      expect(writes()).toEqual([]);
      expect((await create('\u0001'.repeat(512 * 1024))).status).toBe(204);
    });

    it('deletes a key', async () => {
      const res = await send('delete', '/value', {
        query: { key: 'config', modifyIndex: 10 },
      });
      expect(res.status).toBe(204);
      expect(store.has('apps/pay/web/config')).toBe(false);
    });

    it('deletes a folder and nothing next to it', async () => {
      const res = await send('delete', '/folder', { query: { folder: 'db/' } });
      expect(res.status).toBe(204);
      expect([...store.keys()]).toEqual([
        'apps/pay/web/',
        'apps/pay/web/config',
        'apps/pay/web/binary',
        'apps/pay/web/dbx',
        'apps/pay/website',
      ]);
    });

    it.each(['', '/', 'db', '../'])(
      'refuses to delete the folder %j',
      async folder => {
        const res = await send('delete', '/folder', { query: { folder } });
        expect(res.status).toBe(400);
        expect(calls).toEqual([]);
      },
    );

    it('audits changes without the value', async () => {
      await send('post', '/value', { body: { key: 'pw', value: 'hunter2' } });
      expect(auditor.createEvent).toHaveBeenCalledWith({
        eventId: 'key-create',
        severityLevel: 'medium',
        meta: {
          user: 'user:default/mock',
          component: 'component:default/web',
          key: 'apps/pay/web/pw',
        },
      });
      expect(auditEvent.success).toHaveBeenCalled();
    });
  });

  it.each([
    ['is down', () => Promise.reject(new Error(`failed with ${TOKEN}`))],
    ['rejects the token', () => new Response(`bad ${TOKEN}`, { status: 403 })],
    ['fails', () => new Response(`oops ${TOKEN}`, { status: 500 })],
  ])('reports when Consul %s, without details', async (_, respond) => {
    override = respond;
    for (const res of [
      await send('get', '/keys'),
      await send('post', '/value', { body: { key: 'n', value: '' } }),
    ]) {
      expect(res.status).toBe(503);
      expect(res.text).not.toContain(TOKEN);
    }
  });
});

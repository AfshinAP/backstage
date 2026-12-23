import { mockServices } from '@backstage/backend-test-utils';
import { createMockActionContext } from '@backstage/plugin-scaffolder-node-test-utils';
import { createConsulKvApplyAction } from './apply';
import { createConsulKvCheckAction } from './check';

const system = 'system:default/shop';
const web = 'component:default/web';
const update = {
  component: web,
  key: 'old',
  action: 'update',
  modifyIndex: 3,
  value: 's3cret-value',
};
const create = {
  component: web,
  key: 'new',
  action: 'create',
  value: 's3cret-value',
};
const VALUE = 's3cret-value';

const answer = (status: number, body?: object) =>
  Response.json(body, { status });
const failure = (status: number, name: string, message: string) =>
  answer(status, {
    error: { name, message },
    response: { statusCode: status },
  });

let can: Record<string, boolean>;
let writes: { method?: string; body: any }[];
let failWriteOf: string | undefined;
const logs: string[] = [];
const event = { success: jest.fn(), fail: jest.fn() };
const createEvent = jest.fn(async (_: any) => event);

beforeEach(() => {
  can = { create: true, update: true, reveal: true };
  writes = [];
  failWriteOf = undefined;
  logs.length = 0;
  jest.clearAllMocks();
  jest.spyOn(global, 'fetch').mockImplementation(async (input, init) => {
    const url = new URL(String(input));
    if (url.pathname.endsWith('/systems/default/shop/components')) {
      return answer(200, {
        items: [
          { entityRef: web, title: 'web', info: { prefix: 'apps/web/', can } },
          {
            entityRef: 'component:default/x',
            title: 'x',
            problem: 'no access',
          },
        ],
      });
    }
    if (init?.method !== 'GET') {
      const body = JSON.parse(String(init?.body));
      if (body.key === failWriteOf) {
        return failure(409, 'ConflictError', 'changed meanwhile');
      }
      writes.push({ method: init?.method, body });
      return new Response(null, { status: 204 });
    }
    return url.searchParams.get('key') === 'old'
      ? answer(200, { key: 'old', value: 'before', modifyIndex: 3 })
      : failure(404, 'NotFoundError', 'missing');
  });
});
afterEach(() => jest.restoreAllMocks());

const services = {
  auth: mockServices.auth(),
  discovery: mockServices.discovery(),
};
const secrets = {};

const run = async (action: any, input: object, withSecrets: any = secrets) => {
  const log = (message: unknown) => logs.push(String(message));
  const ctx = createMockActionContext({
    input: input as any,
    secrets: withSecrets,
    logger: { info: log, warn: log, error: log, debug: log } as any,
  });
  await action.handler(ctx);
  return Object.fromEntries((ctx.output as jest.Mock).mock.calls);
};
const check = (changes: object[], withSecrets?: any) =>
  run(
    createConsulKvCheckAction({
      ...services,
      auditor: mockServices.auditor.mock({ createEvent: createEvent as any }),
    }),
    { jiraTicket: 'ABC-1', system, changes },
    withSecrets,
  );
const apply = (changes: object[], input: object = {}) =>
  run(createConsulKvApplyAction(services), { changes, ...input });

describe('consul-kv:check', () => {
  it('accepts valid changes, records names only and writes nothing', async () => {
    await check([update, create]);
    expect(writes).toEqual([]);
    expect(event.success).toHaveBeenCalled();
    expect(createEvent.mock.calls[0][0].meta).toMatchObject({
      jiraTicket: 'ABC-1',
      system,
      changes: [
        { component: web, key: 'old', action: 'update' },
        { component: web, key: 'new', action: 'create' },
      ],
    });
    expect(JSON.stringify(createEvent.mock.calls)).not.toContain(VALUE);
    expect(logs.join()).not.toContain(VALUE);
  });

  it('returns what differs from the values in Consul', async () => {
    const { diffs } = await check([update, create]);
    expect(diffs).toMatchObject([
      { source: 'Consul', name: 'apps/web/old', kind: 'changed' },
      { source: 'Consul', name: 'apps/web/new', kind: 'added' },
    ]);
    expect(diffs[0].patch).toContain('-before\n');
    expect(diffs[0].patch).toContain(`+${VALUE}\n`);
  });

  it.each([
    [
      'another component',
      [{ ...update, component: 'component:default/y' }],
      'not a part of',
    ],
    [
      'no access',
      [{ ...update, component: 'component:default/x' }],
      'no access',
    ],
    ['an old version', [{ ...update, modifyIndex: 2 }], 'by someone else'],
    ['an existing name', [{ ...update, action: 'create' }], 'already exists'],
    [
      'a missing name',
      [{ ...create, action: 'update', modifyIndex: 3 }],
      'by someone else',
    ],
    ['a duplicate', [update, update], 'more than once'],
    ['a bad name', [{ ...create, key: '../x' }], 'not valid'],
    ['a folder', [{ ...create, key: 'new/' }], 'not valid'],
  ])('refuses %s', async (_, changes, message) => {
    await expect(check(changes)).rejects.toThrow(message);
    expect(event.fail).toHaveBeenCalled();
    expect(writes).toEqual([]);
  });

  it('refuses changes without permission', async () => {
    can.update = false;
    await expect(check([update])).rejects.toThrow('not allowed to update');
  });

  it('refuses values that are too large', async () => {
    const value = 'x'.repeat(512 * 1024 + 1);
    await expect(check([{ ...create, value }])).rejects.toThrow('larger than');
  });
});

describe('consul-kv:apply', () => {
  it('creates and updates with the version that the user has seen', async () => {
    const output = await apply([update, create]);
    expect(writes).toEqual([
      { method: 'PUT', body: { key: 'old', value: VALUE, modifyIndex: 3 } },
      { method: 'POST', body: { key: 'new', value: VALUE } },
    ]);
    expect(output.summary).toContain('old of component:default/web');
    expect(logs.join() + output.summary).not.toContain(VALUE);
  });

  it('tells what was written when a change fails', async () => {
    failWriteOf = 'new';
    const mergeRequestUrl = 'https://gitlab.example.com/mr/1';
    const error: Error = await apply([update, create], {
      mergeRequestUrl,
    }).then(
      () => new Error('did not fail'),
      e => e,
    );
    expect(error.message).toContain('changed meanwhile');
    expect(error.message).toContain('Written before: old of');
    expect(error.message).toContain('Not written: new of');
    expect(error.message).toContain(mergeRequestUrl);
    expect(error.message).not.toContain(VALUE);
    expect(writes).toHaveLength(1);
  });
});

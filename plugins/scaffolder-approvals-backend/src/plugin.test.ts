import {
  mockCredentials,
  mockServices,
  startTestBackend,
  TestDatabases,
} from '@backstage/backend-test-utils';
import { createServiceFactory } from '@backstage/backend-plugin-api';
import { catalogServiceMock } from '@backstage/plugin-catalog-node/testUtils';
import { notificationService } from '@backstage/plugin-notifications-node';
import type { Knex } from 'knex';
import request from 'supertest';
import { scaffolderApprovalsPlugin } from './plugin';

const PATCH = 'diff --git a/file b/file';
const entity = (kind: string, name: string, owner?: string) => ({
  apiVersion: 'backstage.io/v1alpha1',
  kind,
  metadata: { name, namespace: 'default' },
  relations: owner
    ? [{ type: 'ownedBy', targetRef: `group:default/${owner}` }]
    : [],
});
/** Group memberships of the users of this test. */
const members: Record<string, string[]> = {
  'user:default/alice': ['group:default/product'],
  'user:default/carol': ['group:default/product'],
  'user:default/admin': ['group:default/platform'],
  'user:default/boss': ['group:default/product', 'group:default/platform'],
  'user:default/bob': ['group:default/others'],
};

const databases = TestDatabases.create({ ids: ['SQLITE_3'] });
const send = jest.fn();
const success = jest.fn();
const fail = jest.fn();
const createEvent = jest.fn(async (_: any) => ({ success, fail }));
let knex: Knex;
let server: Awaited<ReturnType<typeof startTestBackend>>['server'];

beforeAll(async () => {
  knex = await databases.init('SQLITE_3');
  const backend = await startTestBackend({
    features: [
      scaffolderApprovalsPlugin,
      mockServices.database.factory({ knex }),
      mockServices.auditor.mock({ createEvent }).factory,
      mockServices.userInfo.mock({
        getUserInfo: async (credentials: any) => {
          const userEntityRef = credentials.principal.userEntityRef;
          return {
            userEntityRef,
            ownershipEntityRefs: members[userEntityRef] ?? [],
          };
        },
      }).factory,
      createServiceFactory({
        service: notificationService,
        deps: {},
        factory: () => ({ send }),
      }),
      catalogServiceMock.factory({
        entities: [
          entity('System', 'payments', 'product'),
          entity('System', 'shop', 'product'),
          entity('System', 'billing', 'others'),
          entity('System', 'orphan'),
          entity('System', 'lost', 'missing'),
          ...['product', 'platform', 'others'].map(n => entity('Group', n)),
        ],
      }),
    ],
  });
  server = backend.server;
}, 60_000);
beforeEach(async () => {
  jest.clearAllMocks();
  send.mockResolvedValue(undefined);
  await knex('approval_requests').delete();
});
afterEach(() => jest.useRealTimers());

const base = '/api/scaffolder-approvals/requests';
const scaffolder = mockCredentials.service.header({
  onBehalfOf: mockCredentials.service('plugin:scaffolder'),
  targetPluginId: 'scaffolder-approvals',
});
const as = (name: string) =>
  mockCredentials.user.header(`user:default/${name}`);

const inHours = (hours: number) =>
  new Date(Date.now() + hours * 3600_000).toISOString();
const input = (overrides = {}) => ({
  taskId: 'task-1',
  title: 'Change payments',
  requestedBy: 'user:default/alice',
  expiresAt: inHours(8),
  allowSelfApproval: false,
  approvals: [
    { name: 'Product owner', ownerOf: ['system:default/payments'] },
    { name: 'Platform', groups: ['platform'] },
  ],
  diffs: [{ source: 'Consul', name: 'a', kind: 'added', patch: PATCH }],
  ...overrides,
});
const post = (path: string, body?: object, authorization = scaffolder) =>
  request(server)
    .post(`${base}${path}`)
    .set('Authorization', authorization)
    .send(body);
const create = async (overrides = {}) => {
  const res = await post('', input(overrides));
  expect(res.body).toEqual({ id: expect.any(String) });
  return res.body.id as string;
};
const poll = async (id: string) => (await post(`/${id}/poll`)).body;
const decide = (id: string, name: string, body: object = {}) =>
  post(`/${id}/decision`, { decision: 'approve', ...body }, as(name));
const get = (path: string, name: string) =>
  request(server).get(`${base}${path}`).set('Authorization', as(name));

describe('scaffolder-approvals plugin', () => {
  it('needs an approval of every group', async () => {
    const id = await create();
    expect(await poll(id)).toMatchObject({
      status: 'pending',
      requirements: [
        {
          name: 'Product owner (payments)',
          approvers: ['group:default/product'],
          approvedBy: [],
        },
        { name: 'Platform', approvers: ['group:default/platform'] },
      ],
    });
    expect(send.mock.calls[0][0]).toMatchObject({
      recipients: {
        entityRef: ['group:default/product', 'group:default/platform'],
        excludeEntityRef: 'user:default/alice',
      },
      payload: { link: `/approvals/${id}` },
    });

    expect((await decide(id, 'carol')).body.status).toBe('pending');
    expect((await poll(id)).status).toBe('pending');
    // Another member of the same group does not help.
    const comment = 'fine';
    expect((await decide(id, 'admin', { comment })).body.status).toBe(
      'approved',
    );
    expect(await poll(id)).toMatchObject({
      status: 'approved',
      requirements: [
        { approvedBy: ['user:default/carol'] },
        { approvedBy: ['user:default/admin'] },
      ],
      decisions: [{ user: 'user:default/carol' }, { comment }],
    });
    expect(send.mock.calls[1][0].recipients.entityRef).toEqual([
      'user:default/alice',
    ]);
    expect(createEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        eventId: 'approval-decision',
        meta: expect.objectContaining({ user: 'user:default/admin' }),
      }),
    );
  });

  it('counts one approval for all groups of a person', async () => {
    const id = await create();
    expect((await decide(id, 'boss')).body.status).toBe('approved');
  });

  it('can need several people of a group', async () => {
    const id = await create({
      approvals: [{ name: 'Two', groups: ['product'], minApprovals: 2 }],
    });
    expect((await decide(id, 'carol')).body.status).toBe('pending');
    expect((await decide(id, 'carol')).status).toBe(409);
    expect((await decide(id, 'boss')).body.status).toBe('approved');
  });

  it('refuses the own approval, unless the template allows it', async () => {
    const id = await create();
    expect((await decide(id, 'alice')).status).toBe(403);
    expect((await get(`/${id}`, 'alice')).body.canDecide).toBe(false);
    const own = await create({ allowSelfApproval: true });
    expect((await get(`/${own}`, 'alice')).body.canDecide).toBe(true);
    expect((await decide(own, 'alice')).status).toBe(200);
  });

  it('ends with a rejection, which needs a comment', async () => {
    const id = await create();
    const decision = 'reject';
    expect((await decide(id, 'carol', { decision })).status).toBe(400);
    expect(
      (await decide(id, 'carol', { decision, comment: '  ' })).status,
    ).toBe(400);
    const res = await decide(id, 'carol', { decision, comment: 'too risky' });
    expect(res.body.status).toBe('rejected');
    expect((await decide(id, 'admin')).status).toBe(409);
    expect(await poll(id)).toMatchObject({
      status: 'rejected',
      decisions: [{ comment: 'too risky' }],
    });
  });

  it('hides requests from everyone else', async () => {
    const id = await create();
    expect((await get(`/${id}`, 'bob')).status).toBe(404);
    expect((await decide(id, 'bob')).status).toBe(404);
    expect((await get('', 'bob')).body.items).toEqual([]);
    expect((await get('/nope', 'admin')).status).toBe(404);

    expect((await get(`/${id}`, 'admin')).body.diffs[0].patch).toBe(PATCH);
    const ids = async (query: string, name: string) =>
      (await get(query, name)).body.items.map((item: any) => item.id);
    expect(await ids('?view=waiting', 'admin')).toEqual([id]);
    expect(await ids('?view=waiting', 'alice')).toEqual([]);
    expect(await ids('?view=mine', 'alice')).toEqual([id]);
    expect(await ids('?view=mine', 'admin')).toEqual([]);
    expect(await ids('?taskId=task-1', 'admin')).toEqual([id]);
    expect(await ids('?taskId=task-2', 'admin')).toEqual([]);
    await decide(id, 'admin');
    expect(await ids('?view=waiting', 'admin')).toEqual([]);
    expect(await ids('', 'admin')).toEqual([id]);
  });

  it('refuses decisions when the task no longer waits', async () => {
    const id = await create();
    const longAgo = new Date(Date.now() - 61_000).toISOString();
    await knex('approval_requests').update({ last_seen_at: longAgo });
    expect((await get(`/${id}`, 'admin')).body.status).toBe('abandoned');
    expect((await decide(id, 'admin')).status).toBe(409);
    // The task was only slow.
    expect((await poll(id)).status).toBe('pending');
    expect((await decide(id, 'admin')).status).toBe(200);

    expect((await post(`/${id}/cancel`)).status).toBe(204);
    expect((await decide(id, 'carol')).status).toBe(409);
    expect((await poll(id)).status).toBe('cancelled');
  });

  it('refuses decisions after the deadline', async () => {
    const id = await create();
    await knex('approval_requests').update({ expires_at: inHours(-1) });
    expect((await decide(id, 'admin')).status).toBe(409);
    expect((await poll(id)).status).toBe('expired');
  });

  it('notices both of two approvals at the same time', async () => {
    const id = await create();
    await Promise.all([decide(id, 'carol'), decide(id, 'admin')]);
    expect((await poll(id)).status).toBe('approved');
  });

  it('groups systems by owner', async () => {
    const ownerOf = ['payments', 'shop', 'billing', 'payments'].map(
      name => `system:default/${name}`,
    );
    const id = await create({ approvals: [{ name: 'Owner', ownerOf }] });
    expect((await poll(id)).requirements).toMatchObject([
      { name: 'Owner (payments, shop)', approvers: ['group:default/product'] },
      { name: 'Owner (billing)', approvers: ['group:default/others'] },
    ]);
  });

  it.each([
    ['an unknown group', { groups: ['nope'] }, 'not in the catalog'],
    ['an unknown entity', { ownerOf: ['system:x'] }, 'not in the catalog'],
    ['no owner', { ownerOf: ['system:orphan'] }, 'has no owner'],
    ['an unknown owner', { ownerOf: ['system:lost'] }, 'not in the catalog'],
    ['nothing', {}, 'needs either'],
    ['empty lists', { ownerOf: [], groups: [] }, 'needs either'],
  ])('fails when the approver is %s', async (_, approval, message) => {
    const approvals = [{ name: 'Owner', ...approval }];
    const res = await post('', input({ approvals }));
    expect(res.status).toBe(400);
    expect(res.body.error.message).toContain(message);
  });

  it('refuses requests without approvals or changes', async () => {
    expect((await post('', input({ approvals: [] }))).status).toBe(400);
    expect((await post('', input({ diffs: [] }))).status).toBe(400);
  });

  it('only lets the scaffolder make, poll and end requests', async () => {
    const id = await create();
    const other = mockCredentials.service.header({
      onBehalfOf: mockCredentials.service('plugin:catalog'),
      targetPluginId: 'scaffolder-approvals',
    });
    for (const authorization of [as('admin'), other]) {
      for (const path of ['', `/${id}/poll`, `/${id}/cancel`]) {
        expect((await post(path, input(), authorization)).status).toBe(403);
      }
    }
    expect(
      (await post(`/${id}/decision`, { decision: 'approve' })).status,
    ).toBe(403);
  });

  it('works without notifications', async () => {
    send.mockRejectedValue(new Error('down'));
    await create();
  });
});

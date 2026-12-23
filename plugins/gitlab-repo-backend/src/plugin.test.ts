import {
  mockCredentials,
  mockServices,
  startTestBackend,
} from '@backstage/backend-test-utils';
import { catalogServiceMock } from '@backstage/plugin-catalog-node/testUtils';
import { AuthorizeResult } from '@backstage/plugin-permission-common';
import request from 'supertest';
import { gitlabRepoPlugin } from './plugin';

const TOKEN = 'integration-secret';
const GITLAB = 'https://gitlab.example.com/api';

const system = (name: string, project?: string) => ({
  apiVersion: 'backstage.io/v1alpha1',
  kind: 'System',
  metadata: {
    name,
    namespace: 'default',
    annotations: project ? { 'gitlab.com/project-slug': project } : undefined,
  },
  spec: { owner: 'team' },
});

const mergeRequest = {
  id: 700,
  iid: 7,
  title: 'Change',
  state: 'opened',
  sha: 'head',
  source_branch: 'feature',
  target_branch: 'main',
  source_project_id: 1,
  target_project_id: 1,
  detailed_merge_status: 'mergeable',
  changes_count: '1',
  author: { name: 'Bot' },
  web_url: 'https://gitlab.example.com/group/payments/-/merge_requests/7',
};

type Upstream = { method: string; path: string; query: any; body: any };
let upstream: Upstream[];
let overrides: Record<string, () => Response>;
const realFetch = global.fetch;

function answer({ method, path, body }: Upstream): Response {
  const custom = overrides[`${method} ${path}`];
  if (custom) return custom();
  if (path === 'graphql') {
    if (body.query.includes('mergeRequest(')) {
      const project = body.variables.gid.endsWith('/700') ? 1 : 2;
      return Response.json({
        data: {
          mergeRequest: {
            project: { id: `gid://gitlab/Project/${project}` },
            diffStats: [{ path: 'a', additions: 1, deletions: 0 }],
          },
        },
      });
    }
    return Response.json({
      data: { createBranch: { errors: [], branch: { name: 'x' } } },
    });
  }
  const rest = path.replace(/^v4\/projects\//, '');
  const binding = `1/repository/files/${encodeURIComponent(
    '.backstage/gitlab-repo.yaml',
  )}/raw`;
  switch (`${method} ${rest}`) {
    case 'GET group%2Fpayments':
      return Response.json({
        id: 1,
        name: 'payments',
        path_with_namespace: 'group/payments',
        default_branch: 'main',
        web_url: 'https://gitlab.example.com/group/payments',
        runners_token: 'runner-secret',
      });
    case `GET ${binding}`:
      return new Response(
        'version: 1\nsystems: [payments, system:default/readonly]\n',
      );
    case 'GET 1/repository/branches/main':
      return Response.json({ name: 'main', protected: true, can_push: true });
    case 'GET 1/repository/branches/feature':
      return Response.json({
        name: 'feature',
        protected: false,
        can_push: true,
      });
    case 'GET 1/repository/branches/stable':
      return Response.json({ name: 'stable', protected: true });
    case 'GET 1/protected_branches':
      return Response.json([{ name: 'main' }, { name: 'release/*' }]);
    case 'GET 1/repository/files/a%2Fb.html/raw':
      return new Response('<script>', {
        headers: { 'content-type': 'text/html' },
      });
    case 'GET 1/merge_requests/7':
      return Response.json(mergeRequest);
    case 'GET 1/merge_requests/7/diffs':
      return Response.json([
        { old_path: 'a', new_path: 'a', diff: '+1', new_file: true },
        { old_path: 'b', new_path: 'b', diff: '', too_large: true },
      ]);
    case 'POST 1/repository/commits':
      return Response.json({ id: 'new' }, { status: 201 });
    case 'POST 1/merge_requests':
      return Response.json({ iid: 8 }, { status: 201 });
    case 'PUT 1/merge_requests/7/merge':
      return Response.json({ state: 'merged' });
    case 'DELETE 1/repository/branches/feature':
      return new Response(null, { status: 204 });
    case 'GET 1/repository/tree':
    case 'GET 1/search':
      return Response.json([]);
    default:
      return Response.json({ message: '404 Not Found' }, { status: 404 });
  }
}

describe('gitlab-repo plugin', () => {
  let denied: Set<string>;
  const authorize = jest.fn(
    async (requests: any[]): Promise<any[]> =>
      requests.map(r => ({
        result:
          r.permission.name.startsWith('gitlab-repo.entity.') &&
          !denied.has(r.permission.name.split('.').pop()) &&
          r.resourceRef !== 'system:default/billing'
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
        gitlabRepoPlugin,
        auditor.factory,
        mockServices.permissions.mock({ authorize }).factory,
        mockServices.rootConfig.factory({
          data: {
            app: { baseUrl: 'https://backstage.example.com' },
            integrations: {
              gitlab: [
                {
                  host: 'gitlab.example.com',
                  token: TOKEN,
                  apiBaseUrl: `${GITLAB}/v4`,
                },
              ],
            },
          },
        }),
        catalogServiceMock.factory({
          entities: [
            system('payments', 'group/payments'),
            system('readonly', 'group/payments'),
            system('billing', 'group/payments'),
            system('impostor', 'group/payments'),
            system('plain'),
            {
              apiVersion: 'backstage.io/v1alpha1',
              kind: 'User',
              metadata: { name: 'mock', namespace: 'default' },
              spec: {
                profile: {
                  displayName: 'Mock User',
                  email: 'mock@example.com',
                },
              },
            },
          ],
        }),
      ],
    });
    server = backend.server;
  });
  beforeEach(() => {
    denied = new Set();
    upstream = [];
    overrides = {};
    auditEvent.success.mockReset();
    auditEvent.fail.mockReset();
    auditor.createEvent.mockReset();
    auditor.createEvent.mockResolvedValue(auditEvent as any);
    jest.spyOn(global, 'fetch').mockImplementation(async (input, init) => {
      const url = new URL(String((input as any).url ?? input));
      if (url.host !== 'gitlab.example.com') return realFetch(input, init);
      const auth = new Headers(init?.headers).get('authorization');
      if (auth !== `Bearer ${TOKEN}`) throw new Error('Wrong GitLab token');
      const call = {
        method: init?.method ?? 'GET',
        path: url.pathname.replace('/api/', ''),
        query: Object.fromEntries(url.searchParams),
        body: init?.body ? JSON.parse(String(init.body)) : undefined,
      };
      upstream.push(call);
      return answer(call);
    });
  });
  afterEach(() => {
    jest.restoreAllMocks();
  });

  const base = '/api/gitlab-repo';
  const api = (name = 'payments') => `${base}/systems/default/${name}`;
  const openSession = async (name = 'payments', body = {}) =>
    request(server)
      .post(`${api(name)}/ide-session`)
      .send(body);
  const project = 'api/v4/projects/group%2Fpayments';
  /** Sends a request the way the Web IDE does. */
  const ide = async (
    method: 'get' | 'post' | 'put' | 'delete',
    path: string,
    body?: object,
    options: { system?: string; token?: string } = {},
  ) => {
    const token = options.token ?? (await openSession()).body.token;
    upstream = [];
    return request(server)
      [method](`${base}/ide/default/${options.system ?? 'payments'}/${path}`)
      .set('Authorization', mockCredentials.none.header())
      .set('PRIVATE-TOKEN', token)
      .send(body);
  };
  const writes = () => upstream.filter(call => call.method !== 'GET');
  const commit = (overrides_ = {}) =>
    ide('post', `${project}/repository/commits`, {
      branch: 'feature',
      commit_message: 'Change',
      actions: [{ action: 'update', file_path: 'a', content: 'x' }],
      ...overrides_,
    });

  describe('access', () => {
    it('returns the project and what the user may do', async () => {
      denied.add('merge');
      const res = await request(server).get(api());
      expect(res.status).toBe(200);
      expect(res.body).toEqual({
        systemRef: 'system:default/payments',
        projectPath: 'group/payments',
        webUrl: 'https://gitlab.example.com/group/payments',
        defaultBranch: 'main',
        can: { update: true, merge: false },
      });
    });

    it.each([
      ['billing', 403, 'not allowed'],
      ['impostor', 403, 'does not list'],
      ['plain', 404, 'annotation'],
      ['nope', 404, 'not found'],
    ])('refuses %s', async (name, status, message) => {
      for (const res of [
        await request(server).get(api(name)),
        await openSession(name),
        await request(server).get(`${api(name)}/merge-requests/7`),
      ]) {
        expect(res.status).toBe(status);
        expect(res.body.error.message).toContain(message);
      }
    });

    it('requires a signed-in user', async () => {
      const res = await request(server)
        .get(api())
        .set('Authorization', mockCredentials.none.header());
      expect(res.status).toBe(401);
    });
  });

  describe('IDE session', () => {
    it('refuses missing, invented and foreign tokens', async () => {
      const { token } = (await openSession()).body;
      const get = (options: object) =>
        ide('get', project, undefined, options).then(res => res.status);
      expect(await get({ token })).toBe(200);
      expect(await get({ token: '' })).toBe(401);
      expect(await get({ token: 'a'.repeat(43) })).toBe(401);
      expect(await get({ token, system: 'readonly' })).toBe(401);
    });

    it('is renewed under the same token, by the same user only', async () => {
      const { token } = (await openSession()).body;
      expect((await openSession('payments', { token })).body.token).toBe(token);
      const res = await request(server)
        .post(`${api()}/ide-session`)
        .set('Authorization', mockCredentials.user.header('user:default/other'))
        .send({ token });
      expect(res.status).toBe(403);
      expect((await openSession('readonly', { token })).status).toBe(403);
      expect((await openSession('payments', { token: 'x' })).status).toBe(400);
    });

    it('stops working when it is closed', async () => {
      const { token } = (await openSession()).body;
      const close = () => request(server).delete(`${api()}/ide-session`);
      await close()
        .set('Authorization', mockCredentials.user.header('user:default/other'))
        .send({ token })
        .expect(204);
      expect((await ide('get', project, undefined, { token })).status).toBe(
        200,
      );
      await close().send({ token }).expect(204);
      expect((await ide('get', project, undefined, { token })).status).toBe(
        401,
      );
    });

    it('stops working as soon as the permission is taken away', async () => {
      const { token } = (await openSession()).body;
      denied.add('read');
      expect((await ide('get', project, undefined, { token })).status).toBe(
        403,
      );
    });
  });

  describe('IDE proxy', () => {
    it('leaves out secrets of the project', async () => {
      const res = await ide('get', project);
      expect(res.body).toMatchObject({ id: 1, default_branch: 'main' });
      expect(JSON.stringify([res.body, res.headers])).not.toMatch(
        /runner-secret|integration-secret/,
      );
    });

    it.each([
      ['get', 'api/v4/user'],
      ['get', 'api/v4/projects'],
      ['get', 'api/v4/projects/group%2Fother'],
      ['get', 'api/v4/projects/2/repository/tree'],
      ['get', `${project}/variables`],
      ['get', `${project}/access_tokens`],
      ['get', `${project}/repository/branches`],
      ['get', `${project}/search?scope=users&search=a`],
      ['post', `${project}/merge_requests`],
      ['put', `${project}/merge_requests/7/merge`],
      ['delete', project],
    ] as const)('refuses %s %s', async (method, path) => {
      expect((await ide(method, path)).status).toBe(403);
      expect(upstream).toEqual([]);
    });

    it('cannot be led to another endpoint through a name', async () => {
      const get = (name: string) =>
        ide('get', `${project}/repository/branches/${name}`);
      await get('..%2F..%2Fvariables');
      expect(upstream.map(call => call.path)).toEqual([
        'v4/projects/1/repository/branches/..%2F..%2Fvariables',
      ]);
      const { token } = (await openSession()).body;
      const raw = await ide(
        'get',
        `${project}/repository/files/%252e%252e/raw`,
        undefined,
        { token },
      );
      expect(raw.status).toBe(404);
    });

    it('drops query parameters that are not known', async () => {
      await ide('get', `${project}/repository/tree?ref=main&private_token=x`);
      expect(upstream[0].query).toEqual({ ref: 'main' });
    });

    it('never serves files as a web page', async () => {
      const res = await ide(
        'get',
        `${project}/repository/files/a%2Fb.html/raw`,
      );
      expect(res.status).toBe(200);
      expect(res.headers['content-type']).toBe('application/octet-stream');
      expect(res.headers['x-content-type-options']).toBe('nosniff');
    });

    it('tells the IDE which branches can be pushed to', async () => {
      const canPush = async (name: string) =>
        (await ide('get', `${project}/repository/branches/${name}`)).body
          .can_push;
      expect(await canPush('main')).toBe(false);
      expect(await canPush('feature')).toBe(true);
      denied.add('update');
      expect(await canPush('feature')).toBe(false);
    });

    it('commits in the name of the user', async () => {
      expect((await commit()).status).toBe(201);
      expect(writes()).toEqual([
        expect.objectContaining({
          path: 'v4/projects/1/repository/commits',
          body: expect.objectContaining({
            branch: 'feature',
            author_name: 'Mock User',
            author_email: 'mock@example.com',
          }),
        }),
      ]);
      expect(auditor.createEvent).toHaveBeenCalledWith(
        expect.objectContaining({
          eventId: 'commit',
          meta: expect.objectContaining({
            user: 'user:default/mock',
            branch: 'feature',
            files: ['update a'],
          }),
        }),
      );
      expect(auditEvent.success).toHaveBeenCalled();
    });

    it('records a commit that GitLab refuses as failed', async () => {
      overrides['POST v4/projects/1/repository/commits'] = () =>
        Response.json({ message: 'File exists' }, { status: 400 });
      const res = await commit();
      expect(res.status).toBe(400);
      expect(res.body.message).toBe('File exists');
      expect(auditEvent.fail).toHaveBeenCalled();
      expect(auditEvent.success).not.toHaveBeenCalled();
    });

    it.each([
      ['the default branch', { branch: 'main' }, 403],
      ['a protected branch', { branch: 'stable' }, 403],
      ['a new branch with a protected name', { branch: 'release/1' }, 403],
      ['a full ref name', { branch: 'refs/heads/main' }, 400],
      ['a force push', { force: true }, 403],
      ['a commit based on another project', { start_project: 2 }, 400],
      ['an invented author', { author_name: 'Boss' }, 400],
    ])('refuses to commit: %s', async (_, body, status) => {
      expect((await commit(body)).status).toBe(status);
      expect(writes()).toEqual([]);
    });

    it('allows new branches, also if the rules cannot be read', async () => {
      const body = { branch: 'new', start_sha: 'abc' };
      expect((await commit(body)).status).toBe(201);
      overrides['GET v4/projects/1/protected_branches'] = () =>
        new Response('', { status: 403 });
      expect((await commit(body)).status).toBe(201);
    });

    it('deletes unprotected branches only', async () => {
      const remove = async (name: string) =>
        (await ide('delete', `${project}/repository/branches/${name}`)).status;
      expect(await remove('feature')).toBe(204);
      expect(await remove('stable')).toBe(403);
      expect(writes()).toEqual([]);
    });

    it('refuses changes without the update permission', async () => {
      denied.add('update');
      expect((await commit()).status).toBe(403);
      expect(
        (await ide('delete', `${project}/repository/branches/feature`)).status,
      ).toBe(403);
      expect(writes()).toEqual([]);
    });
  });

  describe('IDE GraphQL', () => {
    const graphql = (query: string, variables: object = {}) =>
      ide('post', 'api/graphql', { query, variables });

    it('sends its own query for the project of the session', async () => {
      const res = await graphql(
        'mutation createProjectBranch { destroyEverything }',
        { name: 'new', ref: 'main', projectPath: 'group/other' },
      );
      expect(res.status).toBe(200);
      const [{ body }] = writes();
      expect(body.query).not.toContain('destroyEverything');
      expect(body.variables).toEqual({
        name: 'new',
        ref: 'main',
        projectPath: 'group/payments',
      });
    });

    it.each([
      ['an unknown query', 'query currentUser { currentUser { id } }', {}],
      ['an anonymous query', '{ currentUser { id } }', {}],
      ['no query', '', {}],
      [
        'a branch with a protected name',
        'mutation createProjectBranch { x }',
        { name: 'release/2', ref: 'main' },
      ],
      [
        'a merge request of another project',
        'query getMergeRequestDiffStats { x }',
        { gid: 'gid://gitlab/MergeRequest/1' },
      ],
    ])('refuses %s', async (_, query, variables) => {
      expect((await graphql(query, variables)).status).toBe(403);
    });

    it('answers for a merge request of this project', async () => {
      const res = await graphql('query getMergeRequestDiffStats { x }', {
        gid: 'gid://gitlab/MergeRequest/700',
      });
      expect(res.body.data.mergeRequest).toEqual({
        diffStats: [{ path: 'a', additions: 1, deletions: 0 }],
      });
    });

    it('reports the Backstage permissions', async () => {
      const pushCode = async () =>
        (await graphql('query getProjectUserPermissions { x }')).body.data
          .project.userPermissions.pushCode;
      expect(await pushCode()).toBe(true);
      denied.add('update');
      expect(await pushCode()).toBe(false);
    });
  });

  describe('IDE pages', () => {
    const none = mockCredentials.none.header();

    it('sends "Create MR" to the form in Backstage', async () => {
      const res = await request(server)
        .get(
          `${base}/ide/default/payments//group/payments/-/merge_requests/new?nav_source=webide&merge_request[source_branch]=a%2Fb&merge_request[target_branch]=main`,
        )
        .set('Authorization', none);
      expect(res.status).toBe(302);
      expect(res.headers.location).toBe(
        'https://backstage.example.com/catalog/default/system/payments/gitlab?view=new-merge-request&source=a%2Fb&target=main',
      );
    });

    it('serves the IDE to the app only', async () => {
      const res = await request(server)
        .get(`${base}/assets/assets/workbench.html`)
        .set('Authorization', none);
      expect(res.status).toBe(200);
      expect(res.headers['x-frame-options']).toBeUndefined();
      expect(res.headers['content-security-policy']).toContain(
        "frame-ancestors 'self' https://backstage.example.com;",
      );
    });
  });

  describe('merge requests', () => {
    const create = (body = {}) =>
      request(server)
        .post(`${api()}/merge-requests`)
        .send({
          sourceBranch: 'feature',
          targetBranch: 'main',
          title: 'Change',
          ...body,
        });
    const merge = (sha = 'head') =>
      request(server).post(`${api()}/merge-requests/7/merge`).send({ sha });

    it('returns details and changes', async () => {
      const res = await request(server).get(`${api()}/merge-requests/7`);
      expect(res.body).toMatchObject({
        sha: 'head',
        mergeStatus: 'mergeable',
        sameProject: true,
        changes: [{ kind: 'added', diff: '+1' }, { kind: 'modified' }],
        changesTruncated: false,
      });
      expect(res.body.changes[1].diff).toBeUndefined();
    });

    it('creates one without running quick actions', async () => {
      const res = await create({ description: 'Hi\n/merge\r\n  /approve' });
      expect(res.status).toBe(201);
      expect(res.body).toEqual({ iid: 8 });
      const { description } = writes()[0].body;
      expect(description).not.toMatch(/^\s*\/\w/m);
      expect(description).toContain('user:default/mock');
    });

    it('needs existing, different branches and the permission', async () => {
      expect((await create({ sourceBranch: 'main' })).status).toBe(400);
      expect((await create({ sourceBranch: 'nope' })).status).toBe(404);
      denied.add('update');
      expect((await create()).status).toBe(403);
      expect(writes()).toEqual([]);
    });

    it('merges the reviewed commit', async () => {
      expect((await merge()).status).toBe(204);
      expect(writes()[0]).toMatchObject({
        method: 'PUT',
        body: { sha: 'head' },
      });
    });

    it('does not merge without permission', async () => {
      denied.add('merge');
      expect((await merge()).status).toBe(403);
      expect(writes()).toEqual([]);
    });

    it.each([
      ['new commits were pushed', {}, 'older', 409],
      [
        'it needs approval',
        { detailed_merge_status: 'not_approved' },
        'head',
        409,
      ],
      ['it is closed', { state: 'closed' }, 'head', 409],
      ['it comes from a fork', { source_project_id: 9 }, 'head', 400],
    ])('does not merge when %s', async (_, change, sha, status) => {
      overrides['GET v4/projects/1/merge_requests/7'] = () =>
        Response.json({ ...mergeRequest, ...change });
      expect((await merge(sha)).status).toBe(status);
      expect(writes()).toEqual([]);
    });
  });

  it('does not pass a rejected integration token on as a 401', async () => {
    overrides['GET v4/projects/1/merge_requests/7'] = () =>
      new Response('', { status: 401 });
    const res = await request(server).get(`${api()}/merge-requests/7`);
    expect(res.status).toBe(503);
  });
});

import { mockServices, startTestBackend } from '@backstage/backend-test-utils';
import { catalogServiceMock } from '@backstage/plugin-catalog-node/testUtils';
import { AuthorizeResult } from '@backstage/plugin-permission-common';
import community from '@backstage-community/plugin-argocd-backend';
import { ArgoCDService } from '@backstage-community/plugin-argocd-node';
import {
  ArgoApplication,
  ArgoCdClient,
} from '@internal/backstage-plugin-argocd-operations-node';
import request from 'supertest';
import operations from './index';
import { selection } from './selection';

const target = {
  entityRef: 'component:default/web',
  app: 'web',
  appNamespace: 'argocd',
  instance: 'primary',
};
const url = '/api/backstage-community-argocd/operations';
const resource = { kind: 'Service', name: 'web', namespace: 'prod' };
const second = { ...resource, namespace: 'stage' };
const app = {
  metadata: { name: 'web', namespace: 'argocd' },
  spec: { project: 'default' },
  status: {
    sync: { revision: 'abc', status: 'OutOfSync' },
    resources: [
      { ...resource, status: 'OutOfSync' },
      { ...second, status: 'OutOfSync' },
      { ...resource, name: 'old', status: 'OutOfSync', requiresPruning: true },
      { ...resource, name: 'hook', status: 'OutOfSync', hook: true },
    ],
  },
} as unknown as ArgoApplication;
const body = { revisions: ['abc'], resources: [resource] };
afterEach(() => jest.restoreAllMocks());

it('registers on the community backend and enforces view, sync and application scope', async () => {
  let allowed = false;
  const list = jest
    .spyOn(ArgoCDService.prototype, 'listArgoApps')
    .mockResolvedValue({ items: [app as never] });
  const get = jest
    .spyOn(ArgoCdClient.prototype, 'getApp')
    .mockResolvedValue(app);
  const sync = jest.spyOn(ArgoCdClient.prototype, 'sync').mockResolvedValue();
  const { server } = await startTestBackend({
    features: [
      community,
      operations,
      mockServices.rootConfig.factory({
        data: {
          argocd: {
            appLocatorMethods: [
              {
                type: 'config',
                instances: [
                  {
                    name: 'primary',
                    url: 'https://example.org',
                    token: 'test',
                  },
                ],
              },
            ],
          },
        },
      }),
      mockServices.permissions.mock({
        authorize: async requests =>
          requests.map(({ permission }) => ({
            result:
              allowed || permission.name === 'argocd.view.read'
                ? AuthorizeResult.ALLOW
                : AuthorizeResult.DENY,
          })),
      }).factory,
      catalogServiceMock.factory({
        entities: [
          {
            apiVersion: 'backstage.io/v1alpha1',
            kind: 'Component',
            metadata: {
              name: 'web',
              namespace: 'default',
              annotations: {
                'argocd/app-selector': 'team=web',
                'argocd/instance-name': 'primary',
              },
            },
          },
        ],
      }),
    ],
  });
  const api = request(server);
  await api.post(`${url}/sync`).query(target).send(body).expect(403);
  expect(sync).not.toHaveBeenCalled();
  await api.post(`${url}/refresh`).query(target).expect(200);
  expect(get).toHaveBeenCalledWith(expect.objectContaining({ app: 'web' }), {
    refresh: true,
  });
  expect(list).toHaveBeenCalledWith(
    'primary',
    expect.objectContaining({ selector: 'team=web' }),
  );
  allowed = true;
  await api
    .post(`${url}/sync`)
    .query({ ...target, app: 'other' })
    .send(body)
    .expect(403);
  await api
    .post(`${url}/sync`)
    .query(target)
    .send({ ...body, resources: [] })
    .expect(400);
  const preview = await api.get(`${url}/resources`).query(target).expect(200);
  expect(preview.body.apply).toEqual([resource, second]);
  expect(preview.body.prune).toHaveLength(1);
  const response = await api
    .post(`${url}/sync`)
    .query(target)
    .send(body)
    .expect(202);
  expect(sync).toHaveBeenCalledTimes(1);
  expect(sync.mock.calls[0][1].resources).toEqual([resource]);
  const query = { ...target, operationId: response.body.operationId };
  await api.get(`${url}/status`).query(query).expect(200, { phase: 'Pending' });
  get.mockResolvedValueOnce({
    ...app,
    status: {
      operationState: {
        phase: 'Succeeded',
        operation: { info: sync.mock.calls[0][1].infos },
      },
    },
  } as unknown as ArgoApplication);
  await api
    .get(`${url}/status`)
    .query(query)
    .expect(200, { phase: 'Succeeded' });
});
it('rejects stale, empty, pruning, hook and busy selections', () => {
  expect(() => selection(app, ['old'], [resource])).toThrow();
  for (const resources of [
    [],
    [{ ...resource, name: 'old' }],
    [{ ...resource, name: 'hook' }],
  ])
    expect(() => selection(app, ['abc'], resources)).toThrow();
  expect(() =>
    selection({ ...app, operation: {} as never }, ['abc'], [resource]),
  ).toThrow();
});
it('pins multiple source revisions for all changed resources', () => {
  const multi = {
    ...app,
    spec: { sources: [{}, {}] },
    status: { ...app.status, sync: { revisions: ['a', 'b'] } },
  } as unknown as ArgoApplication;
  expect(selection(multi, ['a', 'b'], [resource, second])).toMatchObject({
    resources: [resource, second],
    sourcePositions: [1, 2],
    revisions: ['a', 'b'],
  });
});

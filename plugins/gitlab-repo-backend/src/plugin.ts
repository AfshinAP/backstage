import {
  coreServices,
  createBackendPlugin,
} from '@backstage/backend-plugin-api';
import { ScmIntegrations } from '@backstage/integration';
import { catalogServiceRef } from '@backstage/plugin-catalog-node';
import { createAssetsRouter } from './ide/assets';
import { createIdeProxy } from './ide/proxy';
import { IdeSessions } from './ide/sessions';
import { createRouter } from './router';
import { MergeRequests } from './service/MergeRequests';
import { RepositoryService } from './service/RepositoryService';

export const gitlabRepoPlugin = createBackendPlugin({
  pluginId: 'gitlab-repo',
  register(env) {
    env.registerInit({
      deps: {
        auditor: coreServices.auditor,
        auth: coreServices.auth,
        cache: coreServices.cache,
        catalog: catalogServiceRef,
        config: coreServices.rootConfig,
        httpAuth: coreServices.httpAuth,
        httpRouter: coreServices.httpRouter,
        logger: coreServices.logger,
        permissions: coreServices.permissions,
      },
      async init(deps) {
        const { auditor, auth, cache, catalog, config, httpRouter } = deps;
        const appUrl = config.getString('app.baseUrl');
        const repositories = new RepositoryService({
          auditor,
          auth,
          catalog,
          permissions: deps.permissions,
          integrations: ScmIntegrations.fromConfig(config),
        });
        const sessions = new IdeSessions({ auth, cache });

        // The IDE files are public. The IDE itself authenticates with a
        // session token, which the proxy checks for every request.
        httpRouter.addAuthPolicy({ path: '/assets', allow: 'unauthenticated' });
        httpRouter.addAuthPolicy({ path: '/ide', allow: 'unauthenticated' });
        httpRouter.use(createAssetsRouter({ appUrl }));
        httpRouter.use(
          createIdeProxy({
            appUrl,
            logger: deps.logger,
            repositories,
            sessions,
          }),
        );
        httpRouter.use(
          createRouter({
            httpAuth: deps.httpAuth,
            mergeRequests: new MergeRequests(),
            repositories,
            sessions,
          }),
        );
      },
    });
  },
});

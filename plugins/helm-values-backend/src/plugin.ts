import {
  coreServices,
  createBackendPlugin,
} from '@backstage/backend-plugin-api';
import { ScmIntegrations } from '@backstage/integration';
import { catalogServiceRef } from '@backstage/plugin-catalog-node';
import { createRouter } from './router';
import { HelmValuesService } from './service/HelmValuesService';

export const helmValuesPlugin = createBackendPlugin({
  pluginId: 'helm-values',
  register(env) {
    env.registerInit({
      deps: {
        catalog: catalogServiceRef,
        config: coreServices.rootConfig,
        httpAuth: coreServices.httpAuth,
        httpRouter: coreServices.httpRouter,
        permissions: coreServices.permissions,
      },
      async init({ catalog, config, httpAuth, httpRouter, permissions }) {
        const service = new HelmValuesService({
          catalog,
          permissions,
          integrations: ScmIntegrations.fromConfig(config),
        });
        httpRouter.use(createRouter({ httpAuth, service }));
      },
    });
  },
});

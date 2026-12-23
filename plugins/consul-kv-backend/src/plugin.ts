import {
  coreServices,
  createBackendPlugin,
} from '@backstage/backend-plugin-api';
import { catalogServiceRef } from '@backstage/plugin-catalog-node';
import { createRouter } from './router';
import { readConsulConfig } from './service/config';
import { KvService } from './service/KvService';

export const consulKvPlugin = createBackendPlugin({
  pluginId: 'consul-kv',
  register(env) {
    env.registerInit({
      deps: {
        auditor: coreServices.auditor,
        catalog: catalogServiceRef,
        config: coreServices.rootConfig,
        httpAuth: coreServices.httpAuth,
        httpRouter: coreServices.httpRouter,
        logger: coreServices.logger,
        permissions: coreServices.permissions,
      },
      async init(deps) {
        const consul = readConsulConfig(deps.config);
        if (!consul) {
          deps.logger.warn(
            'Consul tabs do not work: `consul` is not configured',
          );
        }
        const kv = new KvService({
          auditor: deps.auditor,
          catalog: deps.catalog,
          logger: deps.logger,
          permissions: deps.permissions,
          consul,
        });
        deps.httpRouter.use(createRouter({ httpAuth: deps.httpAuth, kv }));
      },
    });
  },
});

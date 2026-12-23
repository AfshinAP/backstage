import {
  coreServices,
  createBackendPlugin,
} from '@backstage/backend-plugin-api';
import { catalogServiceRef } from '@backstage/plugin-catalog-node';
import { createRouter } from './router';
import { readVaultConfig } from './service/config';
import { VaultService } from './service/VaultService';

export const vaultKvPlugin = createBackendPlugin({
  pluginId: 'vault-kv',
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
        const config = readVaultConfig(deps.config);
        if (!config) {
          deps.logger.warn(
            'Vault tabs do not work: `vault.url` and `vault.token` are not both configured',
          );
        }
        const vault = new VaultService({
          auditor: deps.auditor,
          catalog: deps.catalog,
          logger: deps.logger,
          permissions: deps.permissions,
          config,
        });
        deps.httpRouter.use(createRouter({ httpAuth: deps.httpAuth, vault }));
      },
    });
  },
});

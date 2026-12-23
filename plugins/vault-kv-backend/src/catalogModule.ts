import {
  coreServices,
  createBackendModule,
} from '@backstage/backend-plugin-api';
import { vaultKvPermissions } from '@internal/backstage-plugin-vault-kv-common';

/**
 * The permissions are about catalog entities, so they have to be registered by
 * the catalog plugin for conditions such as IS_ENTITY_OWNER to be evaluated.
 */
export const catalogModuleVaultKvPermissions = createBackendModule({
  pluginId: 'catalog',
  moduleId: 'vault-kv-permissions',
  register(reg) {
    reg.registerInit({
      deps: { permissionsRegistry: coreServices.permissionsRegistry },
      async init({ permissionsRegistry }) {
        permissionsRegistry.addPermissions(vaultKvPermissions);
      },
    });
  },
});

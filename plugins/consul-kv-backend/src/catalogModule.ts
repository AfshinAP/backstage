import {
  coreServices,
  createBackendModule,
} from '@backstage/backend-plugin-api';
import { consulKvPermissions } from '@internal/backstage-plugin-consul-kv-common';

/**
 * The permissions are about catalog entities, so they have to be registered by
 * the catalog plugin for conditions such as IS_ENTITY_OWNER to be evaluated.
 */
export const catalogModuleConsulKvPermissions = createBackendModule({
  pluginId: 'catalog',
  moduleId: 'consul-kv-permissions',
  register(reg) {
    reg.registerInit({
      deps: { permissionsRegistry: coreServices.permissionsRegistry },
      async init({ permissionsRegistry }) {
        permissionsRegistry.addPermissions(consulKvPermissions);
      },
    });
  },
});

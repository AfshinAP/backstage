import {
  coreServices,
  createBackendModule,
} from '@backstage/backend-plugin-api';
import { workloadsPermissions } from '@internal/backstage-plugin-kubernetes-workloads-common';

/**
 * The permissions are about catalog entities, so they have to be registered by
 * the catalog plugin for conditions such as IS_ENTITY_OWNER to be evaluated.
 */
export const catalogModuleWorkloadsPermissions = createBackendModule({
  pluginId: 'catalog',
  moduleId: 'kubernetes-workloads-permissions',
  register(reg) {
    reg.registerInit({
      deps: { permissionsRegistry: coreServices.permissionsRegistry },
      async init({ permissionsRegistry }) {
        permissionsRegistry.addPermissions(workloadsPermissions);
      },
    });
  },
});

import {
  coreServices,
  createBackendModule,
} from '@backstage/backend-plugin-api';
import { helmValuesUpdatePermission } from '@internal/backstage-plugin-helm-values-common';

/**
 * The permission is about catalog entities, so it has to be registered by the
 * catalog plugin for conditions such as IS_ENTITY_OWNER to be evaluated.
 */
export const catalogModuleHelmValuesPermission = createBackendModule({
  pluginId: 'catalog',
  moduleId: 'helm-values-permission',
  register(reg) {
    reg.registerInit({
      deps: { permissionsRegistry: coreServices.permissionsRegistry },
      async init({ permissionsRegistry }) {
        permissionsRegistry.addPermissions([helmValuesUpdatePermission]);
      },
    });
  },
});

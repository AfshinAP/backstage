import {
  coreServices,
  createBackendModule,
} from '@backstage/backend-plugin-api';
import { gitlabRepoPermissions } from '@internal/backstage-plugin-gitlab-repo-common';

/**
 * The permissions are about catalog entities, so they have to be registered by
 * the catalog plugin for conditions such as IS_ENTITY_OWNER to be evaluated.
 */
export const catalogModuleGitlabRepoPermissions = createBackendModule({
  pluginId: 'catalog',
  moduleId: 'gitlab-repo-permissions',
  register(reg) {
    reg.registerInit({
      deps: { permissionsRegistry: coreServices.permissionsRegistry },
      async init({ permissionsRegistry }) {
        permissionsRegistry.addPermissions(gitlabRepoPermissions);
      },
    });
  },
});

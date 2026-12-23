import {
  coreServices,
  createBackendModule,
} from '@backstage/backend-plugin-api';
import { scaffolderActionsExtensionPoint } from '@backstage/plugin-scaffolder-node';
import { createVaultKvApplyAction } from './actions/apply';
import { createVaultKvCheckAction } from './actions/check';

/** Adds the vault-kv actions to the scaffolder. */
export const scaffolderModuleVaultKv = createBackendModule({
  pluginId: 'scaffolder',
  moduleId: 'vault-kv',
  register(reg) {
    reg.registerInit({
      deps: {
        auditor: coreServices.auditor,
        auth: coreServices.auth,
        discovery: coreServices.discovery,
        scaffolderActions: scaffolderActionsExtensionPoint,
      },
      async init({ auditor, auth, discovery, scaffolderActions }) {
        scaffolderActions.addActions(
          createVaultKvCheckAction({ auditor, auth, discovery }),
          createVaultKvApplyAction({ auth, discovery }),
        );
      },
    });
  },
});

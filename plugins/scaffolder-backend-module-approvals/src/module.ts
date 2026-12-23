import {
  coreServices,
  createBackendModule,
} from '@backstage/backend-plugin-api';
import { scaffolderActionsExtensionPoint } from '@backstage/plugin-scaffolder-node';
import { createApprovalWaitAction } from './wait';

/** Adds the approval:wait action to the scaffolder. */
export const scaffolderModuleApprovals = createBackendModule({
  pluginId: 'scaffolder',
  moduleId: 'approvals',
  register(reg) {
    reg.registerInit({
      deps: {
        auth: coreServices.auth,
        config: coreServices.rootConfig,
        discovery: coreServices.discovery,
        scaffolderActions: scaffolderActionsExtensionPoint,
      },
      async init({ auth, config, discovery, scaffolderActions }) {
        scaffolderActions.addActions(
          createApprovalWaitAction({
            appUrl: config.getString('app.baseUrl'),
            auth,
            discovery,
          }),
        );
      },
    });
  },
});

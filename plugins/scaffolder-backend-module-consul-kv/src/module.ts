import {
  coreServices,
  createBackendModule,
} from '@backstage/backend-plugin-api';
import { scaffolderActionsExtensionPoint } from '@backstage/plugin-scaffolder-node';
import { createConsulKvApplyAction } from './actions/apply';
import { createConsulKvCheckAction } from './actions/check';

/** Adds the consul-kv actions to the scaffolder. */
export const scaffolderModuleConsulKv = createBackendModule({
  pluginId: 'scaffolder',
  moduleId: 'consul-kv',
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
          createConsulKvCheckAction({ auditor, auth, discovery }),
          createConsulKvApplyAction({ auth, discovery }),
        );
      },
    });
  },
});

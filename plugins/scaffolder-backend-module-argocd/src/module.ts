import {
  coreServices,
  createBackendModule,
} from '@backstage/backend-plugin-api';
import { scaffolderActionsExtensionPoint } from '@backstage/plugin-scaffolder-node';
import { createArgocdDryRunAction } from './actions/dryRun';
import { createArgocdSyncAction } from './actions/sync';
import { ArgoCdClient } from '@internal/backstage-plugin-argocd-operations-node';

/** Adds ArgoCD dry run and selective sync actions to the scaffolder. */
export const scaffolderModuleArgocd = createBackendModule({
  pluginId: 'scaffolder',
  moduleId: 'argocd',
  register(reg) {
    reg.registerInit({
      deps: {
        auditor: coreServices.auditor,
        config: coreServices.rootConfig,
        logger: coreServices.logger,
        scaffolderActions: scaffolderActionsExtensionPoint,
      },
      async init({ auditor, config, logger, scaffolderActions }) {
        const client = ArgoCdClient.fromConfig(config, logger);
        scaffolderActions.addActions(
          createArgocdDryRunAction({ auditor, client }),
          createArgocdSyncAction({ auditor, client }),
        );
      },
    });
  },
});

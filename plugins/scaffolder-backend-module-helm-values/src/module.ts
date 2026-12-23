import {
  coreServices,
  createBackendModule,
} from '@backstage/backend-plugin-api';
import { ScmIntegrations } from '@backstage/integration';
import { scaffolderActionsExtensionPoint } from '@backstage/plugin-scaffolder-node';
import { createHelmValuesAuditAction } from './actions/audit';
import { createGitlabMergeRequestMergeAction } from './actions/mergeRequest';
import { createHelmValuesPrepareAction } from './actions/prepare';

/** Adds the helm-values and merge request actions to the scaffolder. */
export const scaffolderModuleHelmValues = createBackendModule({
  pluginId: 'scaffolder',
  moduleId: 'helm-values',
  register(reg) {
    reg.registerInit({
      deps: {
        auditor: coreServices.auditor,
        auth: coreServices.auth,
        config: coreServices.rootConfig,
        discovery: coreServices.discovery,
        scaffolderActions: scaffolderActionsExtensionPoint,
      },
      async init({ auditor, auth, config, discovery, scaffolderActions }) {
        scaffolderActions.addActions(
          createHelmValuesAuditAction({ auditor }),
          createHelmValuesPrepareAction({ auth, discovery }),
          createGitlabMergeRequestMergeAction({
            auditor,
            integrations: ScmIntegrations.fromConfig(config),
          }),
        );
      },
    });
  },
});

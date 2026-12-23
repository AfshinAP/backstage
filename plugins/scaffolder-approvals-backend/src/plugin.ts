import {
  coreServices,
  createBackendPlugin,
  resolvePackagePath,
} from '@backstage/backend-plugin-api';
import { catalogServiceRef } from '@backstage/plugin-catalog-node';
import { notificationService } from '@backstage/plugin-notifications-node';
import { createRouter } from './router';
import { ApprovalService } from './service/ApprovalService';
import { ApprovalStore } from './service/ApprovalStore';

export const scaffolderApprovalsPlugin = createBackendPlugin({
  pluginId: 'scaffolder-approvals',
  register(env) {
    env.registerInit({
      deps: {
        auditor: coreServices.auditor,
        auth: coreServices.auth,
        catalog: catalogServiceRef,
        database: coreServices.database,
        httpAuth: coreServices.httpAuth,
        httpRouter: coreServices.httpRouter,
        logger: coreServices.logger,
        notifications: notificationService,
        userInfo: coreServices.userInfo,
      },
      async init(deps) {
        const knex = await deps.database.getClient();
        if (!deps.database.migrations?.skip) {
          await knex.migrate.latest({
            directory: resolvePackagePath(
              '@internal/backstage-plugin-scaffolder-approvals-backend',
              'migrations',
            ),
          });
        }
        const service = new ApprovalService({
          auditor: deps.auditor,
          auth: deps.auth,
          catalog: deps.catalog,
          logger: deps.logger,
          notifications: deps.notifications,
          store: new ApprovalStore(knex),
        });
        deps.httpRouter.use(
          createRouter({
            auth: deps.auth,
            httpAuth: deps.httpAuth,
            service,
            userInfo: deps.userInfo,
          }),
        );
      },
    });
  },
});

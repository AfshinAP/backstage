import {
  coreServices,
  createBackendModule,
} from '@backstage/backend-plugin-api';
import { catalogServiceRef } from '@backstage/plugin-catalog-node';
import { kubernetesRouterExtensionPoint } from '@backstage/plugin-kubernetes-node';
import Router from 'express-promise-router';
import { createRouter } from './router';
import { CliSessions } from './service/CliSessions';
import { ClusterClient } from './service/ClusterClient';
import { readWorkloadsConfig } from './service/config';
import { createCliHandler, createExecHandler } from './service/execHandler';
import { WorkloadsService } from './service/WorkloadsService';

/**
 * Adds routes next to those of the core plugin, and uses its clusters and
 * credentials.
 */
export const kubernetesModuleWorkloads = createBackendModule({
  pluginId: 'kubernetes',
  moduleId: 'workloads',
  register(reg) {
    reg.registerInit({
      deps: {
        auditor: coreServices.auditor,
        auth: coreServices.auth,
        catalog: catalogServiceRef,
        config: coreServices.rootConfig,
        httpAuth: coreServices.httpAuth,
        httpRouter: coreServices.httpRouter,
        kubernetesRouter: kubernetesRouterExtensionPoint,
        lifecycle: coreServices.lifecycle,
        logger: coreServices.logger,
        permissions: coreServices.permissions,
        scheduler: coreServices.scheduler,
      },
      async init(deps) {
        const { auditor, auth, httpAuth, httpRouter, logger } = deps;
        const config = readWorkloadsConfig(deps.config);
        // Not called if there is no `kubernetes` section in the config.
        deps.kubernetesRouter.addRouter(core => {
          const clusters = new ClusterClient({
            authStrategyMap: core.authStrategyMap,
            clusterSupplier: core.clusterSupplier,
          });
          const cli =
            config.cli &&
            new CliSessions({
              auth,
              clusters,
              config: config.cli,
              logger,
              maxDurationMs: config.maxDurationMs,
            });
          const workloads = new WorkloadsService({
            auditor,
            catalog: deps.catalog,
            cli,
            clusters,
            config,
            logger,
            objectsProvider: core.objectsProvider,
            permissions: deps.permissions,
          });
          httpRouter.addWebSocketHandler({
            path: '/workloads/exec',
            handler: createExecHandler({ auth, config, logger, workloads }),
          });
          if (cli) {
            httpRouter.addWebSocketHandler({
              path: '/workloads/cli',
              handler: createCliHandler({ auth, config, logger, workloads }),
            });
            deps.lifecycle.addShutdownHook(() => cli.stopAll());
            deps.scheduler
              .scheduleTask({
                id: 'kubernetes-workloads-remove-old-terminals',
                frequency: { minutes: 5 },
                timeout: { minutes: 2 },
                initialDelay: { minutes: 1 },
                fn: () => cli.removeOld(),
              })
              .catch(error =>
                logger.error('Old terminals will not be removed', error),
              );
          }
          const router = Router();
          router.use(
            '/workloads',
            createRouter({ config, httpAuth, logger, workloads }),
          );
          router.use(core.getDefault());
          return router;
        });
      },
    });
  },
});

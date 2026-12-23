import { randomUUID } from 'node:crypto';
import {
  coreServices,
  createBackendModule,
} from '@backstage/backend-plugin-api';
import { catalogServiceRef } from '@backstage/plugin-catalog-node';
import { AuthorizeResult } from '@backstage/plugin-permission-common';
import { InputError, NotAllowedError, NotFoundError } from '@backstage/errors';
import { argocdViewPermission } from '@backstage-community/plugin-argocd-common';
import { ArgoCDService } from '@backstage-community/plugin-argocd-node';
import { ArgoCdClient } from '@internal/backstage-plugin-argocd-operations-node';
import {
  syncPermission,
  ArgoTarget,
} from '@internal/backstage-plugin-argocd-operations-common';
import express, { Request } from 'express';
import Router from 'express-promise-router';
import { z } from 'zod';
import { preview, selection } from './selection';

const text = z.string().min(1);
const targetSchema = z.object({
  app: text,
  instance: text,
  appNamespace: text.optional(),
});
const requestSchema = z.object({
  revisions: z.array(text).min(1),
  resources: z
    .array(
      z.object({
        name: text,
        kind: text,
        group: z.string().optional(),
        namespace: z.string().optional(),
      }),
    )
    .min(1),
});
const marker = 'backstage-operation';

export default createBackendModule({
  pluginId: 'backstage-community-argocd',
  moduleId: 'operations',
  register(reg) {
    reg.registerInit({
      deps: {
        catalog: catalogServiceRef,
        config: coreServices.rootConfig,
        logger: coreServices.logger,
        httpAuth: coreServices.httpAuth,
        httpRouter: coreServices.httpRouter,
        permissions: coreServices.permissions,
        registry: coreServices.permissionsRegistry,
        auditor: coreServices.auditor,
      },
      async init({
        catalog,
        config,
        logger,
        httpAuth,
        httpRouter,
        permissions,
        registry,
        auditor,
      }) {
        registry.addPermissions([syncPermission]);
        const service = new ArgoCDService(config, logger);
        const client = ArgoCdClient.fromConfig(config, logger);
        const router = Router();
        router.use(express.json());
        async function resolve(req: Request, sync = false) {
          const credentials = await httpAuth.credentials(req, {
            allow: ['user'],
          });
          const required = sync
            ? [argocdViewPermission, syncPermission]
            : [argocdViewPermission];
          const decisions = await permissions.authorize(
            required.map(permission => ({ permission })),
            { credentials },
          );
          if (
            required.some(
              (_, i) => decisions[i]?.result !== AuthorizeResult.ALLOW,
            )
          )
            throw new NotAllowedError('Argo CD operation denied');
          const entityRef = text.safeParse(req.query.entityRef);
          if (!entityRef.success) throw new InputError('Expected entityRef');
          const entity = await catalog.getEntityByRef(entityRef.data, {
            credentials,
          });
          if (!entity) throw new NotFoundError('Entity unavailable');
          const a = entity.metadata.annotations ?? {};
          const name = a['argocd/app-name']?.trim();
          const selector = a['argocd/app-selector']?.trim();
          const appNamespace = a['argocd/app-namespace'];
          const project = a['argocd/project-name'];
          if (Boolean(name) === Boolean(selector))
            throw new InputError(
              'Expected one Argo CD application name or selector',
            );
          const instances = a['argocd/instance-name']
            ?.split(',')
            .map(i => i.trim())
            .filter(Boolean);
          const all = service
            .getArgoInstances()
            .filter(i => !instances?.length || instances.includes(i.name));
          const targets = await Promise.all(
            all.map(async instance => {
              const { items } = await service.listArgoApps(instance.name, {
                name,
                selector,
                appNamespace,
                project,
              });
              return items.flatMap(app => {
                const meta = app.metadata;
                if (
                  !meta.name ||
                  (name && meta.name !== name) ||
                  (project && app.spec.project !== project) ||
                  (appNamespace && meta.namespace !== appNamespace)
                )
                  return [];
                return [
                  {
                    instance: instance.name,
                    app: meta.name,
                    appNamespace: meta.namespace,
                  },
                ];
              });
            }),
          );
          return targets.flat();
        }
        async function targetFor(
          req: Request,
          sync: boolean,
        ): Promise<ArgoTarget> {
          const targets = await resolve(req, sync);
          const parsed = targetSchema.safeParse(req.query);
          if (!parsed.success)
            throw new InputError('Invalid Argo CD application');
          const t = parsed.data;
          const match = targets.find(
            r =>
              r.app === t.app &&
              r.instance === t.instance &&
              r.appNamespace === t.appNamespace,
          );
          if (!match)
            throw new NotAllowedError('Application outside entity scope');
          return match;
        }
        router.get('/applications', async (req, res) => {
          res.json(await resolve(req));
        });
        router.post('/refresh', async (req, res) => {
          const target = await targetFor(req, false);
          await client.getApp(target, { refresh: true });
          res.json({ refreshed: true });
        });
        router.get('/resources', async (req, res) => {
          const target = await targetFor(req, true);
          res.json(preview(await client.getApp(target, { refresh: true })));
        });
        router.post('/sync', async (req, res) => {
          const target = await targetFor(req, true);
          const body = requestSchema.safeParse(req.body);
          if (!body.success)
            throw new InputError('Invalid revision or resource selection');
          const operationId = randomUUID();
          const event = await auditor.createEvent({
            eventId: 'application-sync',
            severityLevel: 'high',
            request: req,
            meta: {
              ...target,
              entityRef: String(req.query.entityRef),
              operationId,
              ...body.data,
            },
          });
          try {
            const app = await client.getApp(target, { refresh: true });
            const request = selection(
              app,
              body.data.revisions,
              body.data.resources,
            );
            await client.sync(target, {
              ...request,
              infos: [{ name: marker, value: operationId }],
            });
            await event.success();
            res.status(202).json({ operationId });
          } catch (error) {
            await event.fail({
              error: error instanceof Error ? error : new Error(String(error)),
            });
            throw error;
          }
        });
        router.get('/status', async (req, res) => {
          const target = await targetFor(req, true);
          const id = z.string().uuid().safeParse(req.query.operationId);
          if (!id.success) throw new InputError('Invalid operation ID');
          const state = (await client.getApp(target)).status?.operationState;
          const operation = state?.operation as
            | { info?: { name: string; value: string }[] }
            | undefined;
          if (
            !operation?.info?.some(
              i => i.name === marker && i.value === id.data,
            )
          ) {
            res.json({ phase: 'Pending' });
            return;
          }
          const phase = state?.phase;
          if (phase && ['Succeeded', 'Failed', 'Error'].includes(phase)) {
            const event = await auditor.createEvent({
              eventId: 'application-sync-result',
              severityLevel: 'high',
              request: req,
              meta: { ...target, operationId: id.data, phase },
            });
            if (phase === 'Succeeded') await event.success();
            else
              await event.fail({ error: new Error(`Argo CD sync ${phase}`) });
          }
          res.json({
            phase: state?.phase ?? 'Pending',
            message: state?.message,
          });
        });
        httpRouter.use(Router().use('/operations', router));
      },
    });
  },
});

import type {
  HttpAuthService,
  LoggerService,
} from '@backstage/backend-plugin-api';
import { stringifyEntityRef } from '@backstage/catalog-model';
import { InputError } from '@backstage/errors';
import { WORKLOAD_KINDS } from '@internal/backstage-plugin-kubernetes-workloads-common';
import express from 'express';
import Router from 'express-promise-router';
import { z } from 'zod';
import type { WorkloadsConfig } from './service/config';
import { sendLogs } from './service/sendLogs';
import type { WorkloadsService } from './service/WorkloadsService';

const restartSchema = z.object({
  cluster: z.string(),
  kind: z.enum(WORKLOAD_KINDS),
  name: z.string(),
});

const flag = z
  .enum(['true', 'false'])
  .default('false')
  .transform(value => value === 'true');
const logsSchema = z.object({
  cluster: z.string(),
  pod: z.string(),
  container: z.string(),
  previous: flag,
  follow: flag,
});
const objectSchema = z.object({
  cluster: z.string(),
  apiVersion: z.string(),
  plural: z.string(),
  name: z.string(),
});
const secretSchema = z.object({ cluster: z.string(), name: z.string() });

function parse<T extends z.ZodTypeAny>(schema: T, value: unknown): z.output<T> {
  const result = schema.safeParse(value);
  if (!result.success) {
    throw new InputError(`Invalid request: ${result.error.message}`);
  }
  return result.data;
}

const toComponentRef = (params: { namespace: string; name: string }) =>
  stringifyEntityRef({ kind: 'component', ...params });

export function createRouter(options: {
  config: WorkloadsConfig;
  httpAuth: HttpAuthService;
  logger: LoggerService;
  workloads: WorkloadsService;
}): express.Router {
  const { config, httpAuth, logger, workloads } = options;
  const router = Router();
  router.use(express.json());

  router.get('/:kind(component|system)/:namespace/:name', async (req, res) => {
    const credentials = await httpAuth.credentials(req, { allow: ['user'] });
    const { kind, namespace, name } = req.params;
    const entityRef = stringifyEntityRef({ kind, namespace, name });
    res.json(await workloads.list(entityRef, credentials));
  });

  router.post('/component/:namespace/:name/restart', async (req, res) => {
    const credentials = await httpAuth.credentials(req, { allow: ['user'] });
    const body = parse(restartSchema, req.body);
    await workloads.restart(toComponentRef(req.params), body, credentials);
    res.status(204).end();
  });

  router.get('/component/:namespace/:name/logs', async (req, res) => {
    const credentials = await httpAuth.credentials(req, { allow: ['user'] });
    const query = parse(logsSchema, req.query);
    await sendLogs(
      res,
      signal =>
        workloads.openLogs(
          toComponentRef(req.params),
          query,
          credentials,
          signal,
        ),
      { maxDurationMs: config.maxDurationMs, logger },
    );
  });

  router.get('/component/:namespace/:name/objects', async (req, res) => {
    const credentials = await httpAuth.credentials(req, { allow: ['user'] });
    res.json(
      await workloads.listObjects(toComponentRef(req.params), credentials),
    );
  });

  router.get('/component/:namespace/:name/object', async (req, res) => {
    const credentials = await httpAuth.credentials(req, { allow: ['user'] });
    const target = parse(objectSchema, req.query);
    res.json(
      await workloads.getYaml(toComponentRef(req.params), target, credentials),
    );
  });

  // Not a GET, so that it is not repeated or kept by anything in between.
  router.post(
    '/component/:namespace/:name/secrets/reveal',
    async (req, res) => {
      const credentials = await httpAuth.credentials(req, { allow: ['user'] });
      const target = parse(secretSchema, req.body);
      const values = await workloads.revealSecret(
        toComponentRef(req.params),
        target,
        credentials,
      );
      res.setHeader('Cache-Control', 'no-store').json(values);
    },
  );

  return router;
}

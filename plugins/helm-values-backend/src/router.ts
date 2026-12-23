import type { HttpAuthService } from '@backstage/backend-plugin-api';
import { stringifyEntityRef } from '@backstage/catalog-model';
import { InputError } from '@backstage/errors';
import type { HelmValueChange } from '@internal/backstage-plugin-helm-values-common';
import express from 'express';
import Router from 'express-promise-router';
import { z } from 'zod';
import type { HelmValuesService } from './service/HelmValuesService';

const value = z.union([z.string(), z.number(), z.boolean()]);

const renderSchema = z.object({
  changes: z
    .array(
      z.object({
        file: z.string(),
        path: z.array(z.string()).min(1),
        oldValue: value.nullable(),
        newValue: value,
      }),
    )
    .min(1),
});

export function createRouter(options: {
  httpAuth: HttpAuthService;
  service: HelmValuesService;
}): express.Router {
  const { httpAuth, service } = options;
  const router = Router();
  router.use(express.json());

  const systemRef = (req: express.Request) =>
    stringifyEntityRef({
      kind: 'System',
      namespace: req.params.namespace,
      name: req.params.name,
    });

  router.get('/systems', async (req, res) => {
    const credentials = await httpAuth.credentials(req, { allow: ['user'] });
    res.json({ items: await service.listSystems(credentials) });
  });

  router.get('/systems/:namespace/:name/values', async (req, res) => {
    const credentials = await httpAuth.credentials(req, { allow: ['user'] });
    res.json(await service.getValues(systemRef(req), credentials));
  });

  router.post('/systems/:namespace/:name/render', async (req, res) => {
    const credentials = await httpAuth.credentials(req, { allow: ['user'] });
    const parsed = renderSchema.safeParse(req.body);
    if (!parsed.success) {
      throw new InputError(`Invalid request: ${parsed.error.message}`);
    }
    res.json(
      await service.render(
        systemRef(req),
        parsed.data.changes as HelmValueChange[],
        credentials,
      ),
    );
  });

  return router;
}

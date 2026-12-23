import type { HttpAuthService } from '@backstage/backend-plugin-api';
import { stringifyEntityRef } from '@backstage/catalog-model';
import { InputError } from '@backstage/errors';
import {
  isSecretData,
  type SecretData,
} from '@internal/backstage-plugin-vault-kv-common';
import express from 'express';
import Router from 'express-promise-router';
import { z } from 'zod';
import type { VaultService } from './service/VaultService';

// For Vault, version 0 would mean the latest one.
const version = z.number().int().min(1);
const queryVersion = z.string().regex(/^\d+$/).transform(Number).pipe(version);
// Not z.record(), which leaves out a key such as `__proto__`.
const data = z.custom<SecretData>(isSecretData, 'data must be an object');

const listSchema = z.object({ folder: z.string().default('') });
const secretSchema = z.object({ path: z.string() });
const versionSchema = secretSchema.extend({ version: queryVersion });
const createSchema = secretSchema.extend({ data });
const updateSchema = createSchema.extend({
  currentVersion: z.number().int().min(0),
});
const restoreSchema = secretSchema.extend({ version, currentVersion: version });
const versionsSchema = secretSchema.extend({
  versions: z.array(version).min(1).max(100),
});

function parse<S extends z.ZodTypeAny>(schema: S, input: unknown): z.output<S> {
  const result = schema.safeParse(input);
  if (!result.success) {
    throw new InputError(`Invalid request: ${result.error.message}`);
  }
  return result.data;
}

export function createRouter(options: {
  httpAuth: HttpAuthService;
  vault: VaultService;
}): express.Router {
  const { httpAuth, vault } = options;
  const router = Router();
  // Escaping can make a secret several times larger. The real limit is checked
  // on the decoded data.
  router.use(express.json({ limit: '7mb' }));

  const open = async (req: express.Request) => {
    const credentials = await httpAuth.credentials(req, { allow: ['user'] });
    const { namespace, name } = req.params;
    return vault.open(
      stringifyEntityRef({ kind: 'Component', namespace, name }),
      credentials,
    );
  };
  const base = '/components/:namespace/:name';

  router.get('/systems/:namespace/:name/components', async (req, res) => {
    const credentials = await httpAuth.credentials(req, { allow: ['user'] });
    const { namespace, name } = req.params;
    const systemRef = stringifyEntityRef({ kind: 'System', namespace, name });
    res.json({ items: await vault.listForSystem(systemRef, credentials) });
  });

  router.get(base, async (req, res) => {
    res.json((await open(req)).info);
  });

  router.get(`${base}/secrets`, async (req, res) => {
    const store = await open(req);
    res.json(await store.list(parse(listSchema, req.query).folder));
  });

  router.get(`${base}/secret`, async (req, res) => {
    const store = await open(req);
    res.json(await store.details(parse(secretSchema, req.query).path));
  });

  router.get(`${base}/fields`, async (req, res) => {
    const store = await open(req);
    const input = parse(versionSchema, req.query);
    res.json(await store.fields(input.path, input.version));
  });

  router.get(`${base}/value`, async (req, res) => {
    const store = await open(req);
    const input = parse(versionSchema, req.query);
    // Browsers must not keep secrets.
    res
      .set('Cache-Control', 'no-store')
      .json(await store.reveal(input.path, input.version));
  });

  router.post(`${base}/secret`, async (req, res) => {
    const store = await open(req);
    const input = parse(createSchema, req.body);
    await store.create(input.path, input.data);
    res.status(204).end();
  });

  router.put(`${base}/secret`, async (req, res) => {
    const store = await open(req);
    const input = parse(updateSchema, req.body);
    await store.update(input.path, input.data, input.currentVersion);
    res.status(204).end();
  });

  router.delete(`${base}/secret`, async (req, res) => {
    const store = await open(req);
    await store.destroySecret(parse(secretSchema, req.query).path);
    res.status(204).end();
  });

  router.post(`${base}/versions/restore`, async (req, res) => {
    const store = await open(req);
    const input = parse(restoreSchema, req.body);
    await store.restore(input.path, input.version, input.currentVersion);
    res.status(204).end();
  });

  for (const action of ['delete', 'undelete', 'destroy'] as const) {
    router.post(`${base}/versions/${action}`, async (req, res) => {
      const store = await open(req);
      const input = parse(versionsSchema, req.body);
      await store.changeVersions(action, input.path, input.versions);
      res.status(204).end();
    });
  }

  return router;
}

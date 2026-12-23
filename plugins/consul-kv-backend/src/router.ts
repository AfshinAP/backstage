import type { HttpAuthService } from '@backstage/backend-plugin-api';
import { stringifyEntityRef } from '@backstage/catalog-model';
import { InputError } from '@backstage/errors';
import express from 'express';
import Router from 'express-promise-router';
import { z } from 'zod';
import type { KvService } from './service/KvService';

// In Consul, index 0 would mean "create" when writing, and would turn off the
// check when deleting.
const modifyIndex = z.number().int().min(1);

const listSchema = z.object({ folder: z.string().default('') });
const keySchema = z.object({ key: z.string() });
const createSchema = z.object({ key: z.string(), value: z.string() });
const updateSchema = createSchema.extend({ modifyIndex });
const deleteSchema = keySchema.extend({
  modifyIndex: z.string().regex(/^\d+$/).transform(Number).pipe(modifyIndex),
});
const deleteFolderSchema = z.object({ folder: z.string() });

function parse<S extends z.ZodTypeAny>(schema: S, data: unknown): z.output<S> {
  const result = schema.safeParse(data);
  if (!result.success) {
    throw new InputError(`Invalid request: ${result.error.message}`);
  }
  return result.data;
}

export function createRouter(options: {
  httpAuth: HttpAuthService;
  kv: KvService;
}): express.Router {
  const { httpAuth, kv } = options;
  const router = Router();
  // Escaping can make a value of 512 KB several times larger. The real limit
  // is checked on the decoded value.
  router.use(express.json({ limit: '4mb' }));

  const open = async (req: express.Request) => {
    const credentials = await httpAuth.credentials(req, { allow: ['user'] });
    const { namespace, name } = req.params;
    return kv.open(
      stringifyEntityRef({ kind: 'Component', namespace, name }),
      credentials,
    );
  };
  const base = '/components/:namespace/:name';

  router.get('/systems/:namespace/:name/components', async (req, res) => {
    const credentials = await httpAuth.credentials(req, { allow: ['user'] });
    const { namespace, name } = req.params;
    const systemRef = stringifyEntityRef({ kind: 'System', namespace, name });
    res.json({ items: await kv.listForSystem(systemRef, credentials) });
  });

  router.get(base, async (req, res) => {
    res.json((await open(req)).info);
  });

  router.get(`${base}/keys`, async (req, res) => {
    const store = await open(req);
    const { folder } = parse(listSchema, req.query);
    res.json(await store.list(folder));
  });

  router.get(`${base}/value`, async (req, res) => {
    const store = await open(req);
    const { key } = parse(keySchema, req.query);
    // Values can be secret, so browsers should not keep them.
    res.set('Cache-Control', 'no-store').json(await store.get(key));
  });

  router.post(`${base}/value`, async (req, res) => {
    const store = await open(req);
    const { key, value } = parse(createSchema, req.body);
    await store.create(key, value);
    res.status(204).end();
  });

  router.put(`${base}/value`, async (req, res) => {
    const store = await open(req);
    const input = parse(updateSchema, req.body);
    await store.update(input.key, input.value, input.modifyIndex);
    res.status(204).end();
  });

  router.delete(`${base}/value`, async (req, res) => {
    const store = await open(req);
    const input = parse(deleteSchema, req.query);
    await store.delete(input.key, input.modifyIndex);
    res.status(204).end();
  });

  router.delete(`${base}/folder`, async (req, res) => {
    const store = await open(req);
    await store.deleteFolder(parse(deleteFolderSchema, req.query).folder);
    res.status(204).end();
  });

  return router;
}

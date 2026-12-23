import type { HttpAuthService } from '@backstage/backend-plugin-api';
import { stringifyEntityRef } from '@backstage/catalog-model';
import { InputError } from '@backstage/errors';
import type { RepositoryInfo } from '@internal/backstage-plugin-gitlab-repo-common';
import express from 'express';
import Router from 'express-promise-router';
import { z } from 'zod';
import type { IdeSessions } from './ide/sessions';
import type { MergeRequests } from './service/MergeRequests';
import type { RepositoryService } from './service/RepositoryService';

const sessionSchema = z.object({ token: z.string().optional() });
const listSchema = z.object({
  state: z.enum(['opened', 'merged', 'closed']).default('opened'),
  page: z.coerce.number().int().min(1).default(1),
});
const createSchema = z.object({
  sourceBranch: z.string().min(1),
  targetBranch: z.string().min(1),
  title: z.string().trim().min(1).max(255),
  description: z.string().max(100_000).optional(),
  removeSourceBranch: z.boolean().optional(),
});
const mergeSchema = z.object({ sha: z.string().min(1) });
const iidSchema = z.coerce.number().int().min(1);

function parse<S extends z.ZodTypeAny>(schema: S, data: unknown): z.output<S> {
  const result = schema.safeParse(data);
  if (!result.success) {
    throw new InputError(`Invalid request: ${result.error.message}`);
  }
  return result.data;
}

export function createRouter(options: {
  httpAuth: HttpAuthService;
  mergeRequests: MergeRequests;
  repositories: RepositoryService;
  sessions: IdeSessions;
}): express.Router {
  const { httpAuth, mergeRequests, repositories, sessions } = options;
  const router = Router();
  router.use(express.json());

  const open = async (req: express.Request) => {
    const credentials = await httpAuth.credentials(req, { allow: ['user'] });
    const { namespace, name } = req.params;
    const repo = await repositories.open(
      stringifyEntityRef({ kind: 'System', namespace, name }),
      credentials,
    );
    return { credentials, repo };
  };
  const base = '/systems/:namespace/:name';

  router.get(base, async (req, res) => {
    const { repo } = await open(req);
    const info: RepositoryInfo = {
      systemRef: repo.systemRef,
      projectPath: repo.project.path,
      webUrl: repo.project.webUrl,
      defaultBranch: repo.project.defaultBranch,
      can: repo.can,
    };
    res.json(info);
  });

  // Opens a session, or renews the one in the body.
  router.post(`${base}/ide-session`, async (req, res) => {
    const { token } = parse(sessionSchema, req.body);
    const { credentials, repo } = await open(req);
    res.json(await sessions.open(repo.systemRef, credentials, token));
  });

  router.delete(`${base}/ide-session`, async (req, res) => {
    const credentials = await httpAuth.credentials(req, { allow: ['user'] });
    const { token } = parse(sessionSchema.required(), req.body);
    await sessions.close(token, credentials);
    res.status(204).end();
  });

  router.get(`${base}/branches`, async (req, res) => {
    const { repo } = await open(req);
    const search = parse(z.string().optional(), req.query.search);
    res.json({ items: await mergeRequests.listBranches(repo, search) });
  });

  router.get(`${base}/merge-requests`, async (req, res) => {
    const { repo } = await open(req);
    res.json(await mergeRequests.list(repo, parse(listSchema, req.query)));
  });

  router.post(`${base}/merge-requests`, async (req, res) => {
    const { repo } = await open(req);
    const input = parse(createSchema, req.body);
    res.status(201).json(await mergeRequests.create(repo, input));
  });

  router.get(`${base}/merge-requests/:iid`, async (req, res) => {
    const { repo } = await open(req);
    res.json(await mergeRequests.get(repo, parse(iidSchema, req.params.iid)));
  });

  router.post(`${base}/merge-requests/:iid/merge`, async (req, res) => {
    const { repo } = await open(req);
    const { sha } = parse(mergeSchema, req.body);
    await mergeRequests.merge(repo, parse(iidSchema, req.params.iid), sha);
    res.status(204).end();
  });

  return router;
}

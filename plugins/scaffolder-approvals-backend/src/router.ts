import type {
  AuthService,
  HttpAuthService,
  UserInfoService,
} from '@backstage/backend-plugin-api';
import { InputError, NotAllowedError } from '@backstage/errors';
import express from 'express';
import Router from 'express-promise-router';
import { z } from 'zod';
import type { ApprovalService, Viewer } from './service/ApprovalService';

const createSchema = z.object({
  taskId: z.string().min(1),
  title: z.string().min(1).max(500),
  templateRef: z.string().optional(),
  requestedBy: z.string().min(1),
  expiresAt: z.string().datetime(),
  allowSelfApproval: z.boolean(),
  approvals: z
    .array(
      z.object({
        name: z.string().min(1),
        groups: z.array(z.string().min(1)).optional(),
        ownerOf: z.array(z.string().min(1)).optional(),
        minApprovals: z.number().int().min(1).optional(),
      }),
    )
    .min(1),
  diffs: z
    .array(
      z.object({
        source: z.string(),
        name: z.string(),
        kind: z.enum(['added', 'changed']),
        patch: z.string(),
        note: z.string().optional(),
      }),
    )
    .min(1),
});

const listSchema = z.object({
  view: z.enum(['waiting', 'mine', 'all']).default('all'),
  taskId: z.string().optional(),
});

const decisionSchema = z
  .object({
    decision: z.enum(['approve', 'reject']),
    comment: z.string().trim().max(2000).optional(),
  })
  .refine(value => value.decision === 'approve' || value.comment, {
    message: 'a rejection needs a comment',
  });

function parse<S extends z.ZodTypeAny>(schema: S, input: unknown): z.output<S> {
  const result = schema.safeParse(input);
  if (!result.success) {
    throw new InputError(`Invalid request: ${result.error.message}`);
  }
  return result.data;
}

export function createRouter(options: {
  auth: AuthService;
  httpAuth: HttpAuthService;
  service: ApprovalService;
  userInfo: UserInfoService;
}): express.Router {
  const { auth, httpAuth, service, userInfo } = options;
  const router = Router();
  // Diffs of Consul values can be large.
  router.use(express.json({ limit: '20mb' }));

  /** Other plugins must not be able to make or end requests. */
  const assertScaffolder = async (req: express.Request) => {
    const credentials = await httpAuth.credentials(req, { allow: ['service'] });
    if (
      !auth.isPrincipal(credentials, 'service') ||
      credentials.principal.subject !== 'plugin:scaffolder'
    ) {
      throw new NotAllowedError('Only the scaffolder can do this');
    }
  };
  const getViewer = async (req: express.Request): Promise<Viewer> => {
    const credentials = await httpAuth.credentials(req, { allow: ['user'] });
    const info = await userInfo.getUserInfo(credentials);
    return {
      userRef: info.userEntityRef,
      refs: [...new Set([info.userEntityRef, ...info.ownershipEntityRefs])],
    };
  };

  // Used by the approval:wait action

  router.post('/requests', async (req, res) => {
    await assertScaffolder(req);
    const id = await service.create(parse(createSchema, req.body));
    res.status(201).json({ id });
  });

  router.post('/requests/:id/poll', async (req, res) => {
    await assertScaffolder(req);
    res.json(await service.poll(req.params.id));
  });

  router.post('/requests/:id/cancel', async (req, res) => {
    await assertScaffolder(req);
    await service.cancel(req.params.id);
    res.status(204).end();
  });

  // Used by the Approvals page

  router.get('/requests', async (req, res) => {
    const viewer = await getViewer(req);
    res.json({
      items: await service.list(viewer, parse(listSchema, req.query)),
    });
  });

  router.get('/requests/:id', async (req, res) => {
    res.json(await service.get(req.params.id, await getViewer(req)));
  });

  router.post('/requests/:id/decision', async (req, res) => {
    const viewer = await getViewer(req);
    const input = parse(decisionSchema, req.body);
    res.json(await service.decide(req.params.id, viewer, input, req));
  });

  return router;
}

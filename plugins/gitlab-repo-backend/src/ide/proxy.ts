import type { LoggerService } from '@backstage/backend-plugin-api';
import { stringifyEntityRef } from '@backstage/catalog-model';
import { InputError, NotAllowedError, serializeError } from '@backstage/errors';
import express from 'express';
import Router from 'express-promise-router';
import { z } from 'zod';
import { segment } from '../service/GitLabClient';
import type { Repository } from '../service/Repository';
import type { RepositoryService } from '../service/RepositoryService';
import { runGraphql } from './graphql';
import type { IdeSessions } from './sessions';

type Call = {
  repo: Repository;
  /** Decoded path segments that matched a `:name`. */
  params: string[];
  query: URLSearchParams;
  body: unknown;
};
type Result = Response | { json: unknown };
type Endpoint = {
  method: string;
  path: string[];
  handle: (call: Call) => Promise<Result>;
};

const pick = (data: any, keys: string[]) =>
  Object.fromEntries(keys.filter(k => k in data).map(k => [k, data[k]]));

/** Passes a read on to GitLab with the listed query parameters only. */
const read =
  (toPath: (...params: string[]) => string, allowedQuery: string[] = []) =>
  ({ repo, params, query }: Call) =>
    repo.client.fetch(repo.path(toPath(...params.map(segment))), {
      query: Object.fromEntries(
        allowedQuery.map(key => [key, query.get(key) ?? undefined]),
      ),
    });

/** Like `read`, but changes the JSON of a successful response. */
const readJson =
  (
    toPath: (...params: string[]) => string,
    convert: (data: any, repo: Repository) => unknown,
  ) =>
  async (call: Call): Promise<Result> => {
    const response = await read(toPath)(call);
    if (!response.ok) return response;
    return { json: convert(await response.json(), call.repo) };
  };

const filePath = z.string().min(1);
// Strict, because GitLab has more parameters, such as `start_project`, which
// would copy files from any project that the shared token can read.
const commitSchema = z
  .object({
    branch: z.string().min(1),
    commit_message: z.string().min(1),
    start_sha: z.string().optional(),
    start_branch: z.string().optional(),
    force: z.boolean().optional(),
    actions: z.array(
      z
        .object({
          action: z.enum(['create', 'delete', 'move', 'update', 'chmod']),
          file_path: filePath,
          previous_path: filePath.optional(),
          content: z.string().optional(),
          encoding: z.enum(['text', 'base64']).optional(),
          last_commit_id: z.string().optional(),
          execute_filemode: z.boolean().optional(),
        })
        .strict(),
    ),
  })
  .strict();

async function createCommit({ repo, body }: Call): Promise<Result> {
  const parsed = commitSchema.safeParse(body);
  if (!parsed.success) {
    throw new InputError(`Invalid commit: ${parsed.error.message}`);
  }
  const { force, ...commit } = parsed.data;
  if (force) throw new NotAllowedError('Force pushes are not allowed');
  await repo.assertWritableBranch(commit.branch);

  const author = await repo.getAuthor();
  return repo.audited(
    'commit',
    {
      branch: commit.branch,
      files: commit.actions.map(a => `${a.action} ${a.file_path}`),
    },
    () =>
      repo.client.fetch(repo.path('repository/commits'), {
        method: 'POST',
        body: {
          ...commit,
          author_name: author.name,
          author_email: author.email,
        },
      }),
  );
}

async function deleteBranch({ repo, params: [name] }: Call): Promise<Result> {
  await repo.assertWritableBranch(name);
  return repo.audited('branch-delete', { branch: name }, () =>
    repo.client.fetch(repo.path(`repository/branches/${segment(name)}`), {
      method: 'DELETE',
    }),
  );
}

/** What the Web IDE may do. Everything else is refused. */
const ENDPOINTS: Endpoint[] = [
  {
    method: 'GET',
    path: [],
    // The full response holds secrets, such as the runner token.
    handle: async ({ repo }) => ({
      json: {
        id: repo.project.id,
        name: repo.project.name,
        path_with_namespace: repo.project.path,
        web_url: repo.project.webUrl,
        default_branch: repo.project.defaultBranch,
        empty_repo: false,
        can_create_merge_request_in: repo.can.update,
      },
    }),
  },
  { method: 'GET', path: ['push_rule'], handle: read(() => 'push_rule') },
  {
    method: 'GET',
    path: ['repository', 'branches', ':name'],
    handle: readJson(
      name => `repository/branches/${name}`,
      (branch, repo) => ({
        ...pick(branch, ['name', 'commit', 'web_url', 'protected', 'default']),
        // Makes the IDE ask for a new branch instead.
        can_push: repo.can.update && !branch.protected && !branch.default,
      }),
    ),
  },
  {
    method: 'DELETE',
    path: ['repository', 'branches', ':name'],
    handle: deleteBranch,
  },
  {
    method: 'GET',
    path: ['repository', 'tree'],
    handle: read(
      () => 'repository/tree',
      ['ref', 'path', 'recursive', 'pagination', 'per_page', 'page'],
    ),
  },
  {
    method: 'GET',
    path: ['repository', 'files', ':path', 'raw'],
    handle: read(path => `repository/files/${path}/raw`, ['ref']),
  },
  {
    method: 'POST',
    path: ['repository', 'commits'],
    handle: createCommit,
  },
  {
    method: 'GET',
    path: ['repository', 'commits', ':sha'],
    handle: read(sha => `repository/commits/${sha}`),
  },
  {
    method: 'GET',
    path: ['repository', 'commits', ':sha', 'diff'],
    handle: read(sha => `repository/commits/${sha}/diff`, ['per_page', 'page']),
  },
  {
    method: 'GET',
    path: ['repository', 'commits', ':sha', 'sequence'],
    handle: read(sha => `repository/commits/${sha}/sequence`),
  },
  {
    method: 'GET',
    path: ['merge_requests', ':iid'],
    handle: readJson(
      iid => `merge_requests/${iid}`,
      mr =>
        pick(mr, [
          'id',
          'iid',
          'source_branch',
          'source_project_id',
          'target_branch',
          'target_project_id',
          'web_url',
          'diff_refs',
        ]),
    ),
  },
  {
    method: 'GET',
    path: ['search'],
    handle: call => {
      // Other scopes would return members, comments and more.
      if (call.query.get('scope') !== 'blobs') {
        throw new NotAllowedError('Only files can be searched');
      }
      return read(
        () => 'search',
        ['scope', 'search', 'ref', 'search_type', 'per_page', 'page'],
      )(call);
    },
  },
];

function findEndpoint(method: string, path: string[]) {
  for (const endpoint of ENDPOINTS) {
    if (
      endpoint.method === method &&
      endpoint.path.length === path.length &&
      endpoint.path.every((p, i) => p.startsWith(':') || p === path[i])
    ) {
      const params = path.filter((_, i) => endpoint.path[i].startsWith(':'));
      return { endpoint, params };
    }
  }
  return undefined;
}

function isSameProject(id: string, repo: Repository) {
  return (
    id === String(repo.project.id) ||
    id.toLocaleLowerCase('en-US') ===
      repo.project.path.toLocaleLowerCase('en-US')
  );
}

/**
 * Stands in for GitLab towards the Web IDE. It accepts the few requests that
 * the IDE needs, checks them against the user's Backstage permissions, and
 * sends them with the shared token, which never leaves the backend.
 */
export function createIdeProxy(options: {
  appUrl: string;
  logger: LoggerService;
  repositories: RepositoryService;
  sessions: IdeSessions;
}): express.Router {
  const { appUrl, logger, repositories, sessions } = options;
  const router = Router();
  const parseBody = express.json({ limit: '50mb' });

  router.use('/ide', async (req, res) => {
    // `req.url` is still encoded, so `group%2Fproject` stays one segment.
    const url = new URL(req.url, 'http://localhost');
    let segments: string[];
    try {
      segments = url.pathname
        .split('/')
        .filter(Boolean)
        .map(decodeURIComponent);
    } catch {
      throw new InputError('Invalid path');
    }
    const [namespace, name, ...path] = segments;
    if (!namespace || !name) throw new NotAllowedError('Not available');
    const systemRef = stringifyEntityRef({ kind: 'System', namespace, name });

    // The IDE opens pages of "GitLab" in a new browser tab, without a token.
    if (req.method === 'GET' && path[0] !== 'api') {
      res.redirect(toTabUrl(appUrl, { namespace, name }, path, url));
      return;
    }

    try {
      const repo = await repositories.open(
        systemRef,
        await sessions.authenticate(req.header('PRIVATE-TOKEN'), systemRef),
      );
      // Only read after the user is known.
      await new Promise<void>((resolve, reject) =>
        parseBody(req, res, error => (error ? reject(error) : resolve())),
      );

      let result: Result;
      if (path.join('/') === 'api/graphql' && req.method === 'POST') {
        result = { json: await runGraphql(repo, req.body) };
      } else {
        const [api, version, projects, id, ...rest] = path;
        const match = findEndpoint(req.method, rest);
        if (
          `${api}/${version}/${projects}` !== 'api/v4/projects' ||
          !id ||
          !isSameProject(id, repo) ||
          !match
        ) {
          throw new NotAllowedError('Not available in the Backstage Web IDE');
        }
        result = await match.endpoint.handle({
          repo,
          params: match.params,
          query: url.searchParams,
          body: req.body,
        });
      }
      await send(res, result);
    } catch (error) {
      const status = toStatus(error);
      if (status >= 500) logger.error('Web IDE request failed', error as Error);
      // The IDE shows `message`, as GitLab would send it.
      const { message } = serializeError(error as Error);
      res.status(status).json({ message, errors: [{ message }] });
    }
  });

  return router;
}

async function send(res: express.Response, result: Result) {
  res.setHeader('Cache-Control', 'no-store');
  if ('json' in result && !(result instanceof Response)) {
    res.json(result.json);
    return;
  }
  const response = result as Response;
  const isJson = response.headers
    .get('content-type')
    ?.startsWith('application/json');
  // Repository files must never be shown as a page of the Backstage origin.
  res.setHeader(
    'Content-Type',
    isJson ? 'application/json' : 'application/octet-stream',
  );
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.status(response.status);
  res.end(Buffer.from(await response.arrayBuffer()));
}

function toStatus(error: any): number {
  switch (error?.name) {
    case 'InputError':
      return 400;
    case 'AuthenticationError':
      return 401;
    case 'NotAllowedError':
      return 403;
    case 'NotFoundError':
      return 404;
    case 'ConflictError':
      return 409;
    case 'ServiceUnavailableError':
      return 503;
    default:
      // Set by the body parser, for example when a commit is too large.
      return typeof error?.statusCode === 'number' ? error.statusCode : 500;
  }
}

/** Turns "new merge request" into the form in Backstage. */
function toTabUrl(
  appUrl: string,
  system: { namespace: string; name: string },
  path: string[],
  url: URL,
) {
  const target = new URL(
    `${appUrl.replace(/\/+$/, '')}/catalog/${encodeURIComponent(
      system.namespace,
    )}/system/${encodeURIComponent(system.name)}/gitlab`,
  );
  if (path.slice(-2).join('/') === 'merge_requests/new') {
    target.searchParams.set('view', 'new-merge-request');
    for (const key of ['source', 'target']) {
      const branch = url.searchParams.get(`merge_request[${key}_branch]`);
      if (branch) target.searchParams.set(key, branch);
    }
  } else {
    target.searchParams.set('view', 'project');
  }
  return target.toString();
}

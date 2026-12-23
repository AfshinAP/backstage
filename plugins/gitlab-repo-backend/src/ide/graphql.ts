import { InputError, NotAllowedError } from '@backstage/errors';
import { z } from 'zod';
import type { Repository } from '../service/Repository';

type Operation = (repo: Repository, variables: unknown) => Promise<unknown>;

function parse<T>(schema: z.ZodType<T>, variables: unknown): T {
  const result = schema.safeParse(variables);
  if (!result.success) throw new NotAllowedError('Invalid query variables');
  return result.data;
}

/**
 * The queries of the Web IDE. The backend sends its own copies with checked
 * variables, because any other query could read or change anything that the
 * shared token can. The project always comes from the session.
 */
const OPERATIONS = new Map<string, Operation>([
  [
    'getProjectUserPermissions',
    async repo => ({
      data: {
        project: {
          userPermissions: {
            createMergeRequestIn: repo.can.update,
            readMergeRequest: true,
            pushCode: repo.can.update,
          },
        },
      },
    }),
  ],
  [
    'getRefMetadata',
    async (repo, variables) => {
      const { ref } = parse(z.object({ ref: z.string() }), variables);
      return repo.client.graphql(
        `query getRefMetadata($ref: String!, $projectPath: ID!) {
          project(fullPath: $projectPath) {
            repository { tree(ref: $ref) { lastCommit { sha } } }
          }
        }`,
        { ref, projectPath: repo.project.path },
      );
    },
  ],
  [
    'searchProjectBranches',
    async (repo, variables) => {
      const { searchPattern, limit, offset } = parse(
        z.object({
          searchPattern: z.string(),
          limit: z.number().int().min(1).max(1000),
          offset: z.number().int().min(0),
        }),
        variables,
      );
      return repo.client.graphql(
        `query searchProjectBranches($projectPath: ID!, $searchPattern: String!, $limit: Int!, $offset: Int!) {
          project(fullPath: $projectPath) {
            repository {
              branchNames(searchPattern: $searchPattern, limit: $limit, offset: $offset)
            }
          }
        }`,
        { searchPattern, limit, offset, projectPath: repo.project.path },
      );
    },
  ],
  [
    'getMergeRequestDiffStats',
    async (repo, variables) => {
      const { gid } = parse(z.object({ gid: z.string() }), variables);
      const result = await repo.client.graphql(
        `query getMergeRequestDiffStats($gid: MergeRequestID!) {
          mergeRequest(id: $gid) {
            project { id }
            diffStats { path additions deletions }
          }
        }`,
        { gid },
      );
      const mr = result.data?.mergeRequest;
      if (mr?.project?.id !== `gid://gitlab/Project/${repo.project.id}`) {
        throw new NotAllowedError('The merge request is in another project');
      }
      return { data: { mergeRequest: { diffStats: mr.diffStats } } };
    },
  ],
  [
    'createProjectBranch',
    async (repo, variables) => {
      const { name, ref } = parse(
        z.object({ name: z.string().min(1), ref: z.string().min(1) }),
        variables,
      );
      await repo.assertWritableBranch(name);
      return repo.audited('branch-create', { branch: name, ref }, async () => {
        const result = await repo.client.graphql(
          `mutation createProjectBranch($projectPath: ID!, $name: String!, $ref: String!) {
            createBranch(input: { projectPath: $projectPath, name: $name, ref: $ref }) {
              errors
              branch { name }
            }
          }`,
          { name, ref, projectPath: repo.project.path },
        );
        const problems = [
          ...(result.errors ?? []).map((e: any) => e.message),
          ...(result.data?.createBranch?.errors ?? []),
        ];
        if (problems.length) throw new InputError(problems.join('; '));
        return result;
      });
    },
  ],
]);

export async function runGraphql(repo: Repository, body: any) {
  const name = String(body?.query ?? '').match(
    /^\s*(?:query|mutation)\s+(\w+)/,
  )?.[1];
  const operation = name && OPERATIONS.get(name);
  if (!operation) {
    throw new NotAllowedError('Not available in the Backstage Web IDE');
  }
  return operation(repo, body.variables);
}

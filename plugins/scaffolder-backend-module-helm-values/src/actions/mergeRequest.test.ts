import { mockServices } from '@backstage/backend-test-utils';
import { ConfigReader } from '@backstage/config';
import { ScmIntegrations } from '@backstage/integration';
import { createMockActionContext } from '@backstage/plugin-scaffolder-node-test-utils';
import { createGitlabMergeRequestMergeAction } from './mergeRequest';

const projectUrl = 'https://gitlab.example.com/group/payments';
const mergeRequestUrl = `${projectUrl}/-/merge_requests/7`;

describe('gitlab:merge-request:merge', () => {
  const fail = jest.fn();
  const success = jest.fn();
  const createEvent = jest.fn(async (_: unknown) => ({ fail, success }));
  const action = createGitlabMergeRequestMergeAction({
    auditor: mockServices.auditor.mock({ createEvent }),
    pollIntervalMs: 1,
    integrations: ScmIntegrations.fromConfig(
      new ConfigReader({
        integrations: {
          gitlab: [
            {
              host: 'gitlab.example.com',
              token: 't',
              apiBaseUrl: 'https://gitlab.example.com/api/v4',
            },
          ],
        },
      }),
    ),
  });

  let merges: any[];
  /** Serves the given MR states in order, and repeats the last one. */
  function mockGitLab(
    states: object[],
    options: { mergeStatus?: number[]; blobOnMain?: string } = {},
  ) {
    merges = [];
    let merged = false;
    const mergeStatus = options.mergeStatus ?? [200];
    jest.spyOn(global, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      expect(url).toContain('/projects/group%2Fpayments/');
      if (url.includes('/repository/files/')) {
        return Response.json({
          blob_id: url.endsWith('ref=main')
            ? options.blobOnMain ?? 'blob'
            : 'blob',
        });
      }
      if (init?.method === 'PUT') {
        merges.push(JSON.parse(String(init.body)));
        const status = mergeStatus.shift() ?? 200;
        merged = status === 200;
        return Response.json({}, { status });
      }
      const state = states.length > 1 ? states.shift() : states[0];
      return Response.json({
        state: merged ? 'merged' : 'opened',
        sha: 'head',
        target_branch: 'main',
        merge_commit_sha: merged ? 'merge-sha' : null,
        ...state,
      });
    });
  }

  const run = async (input = {}) => {
    const ctx = createMockActionContext({
      input: {
        jiraTicket: 'ABC-1',
        projectUrl,
        mergeRequestUrl,
        baseCommit: 'base',
        files: ['prod/values.yaml'],
        ...input,
      },
    });
    await action.handler(ctx as any);
    return ctx.output as jest.Mock;
  };

  beforeEach(() => jest.clearAllMocks());
  afterEach(() => jest.restoreAllMocks());

  it('waits for the pipeline, pins the commit and returns the merge commit', async () => {
    mockGitLab([
      { detailed_merge_status: 'checking' },
      {
        detailed_merge_status: 'ci_must_pass',
        head_pipeline: { status: 'running' },
      },
      { detailed_merge_status: 'mergeable' },
    ]);
    const output = await run();
    expect(output).toHaveBeenCalledWith('mergeCommitSha', 'merge-sha');
    expect(merges).toEqual([
      { sha: 'head', should_remove_source_branch: true },
    ]);
    expect(createEvent.mock.calls[0][0]).toMatchObject({
      meta: { jiraTicket: 'ABC-1' },
    });
    expect(success).toHaveBeenCalledTimes(1);
  });

  it('tries again when GitLab is not ready to merge', async () => {
    mockGitLab([{ detailed_merge_status: 'mergeable' }], {
      mergeStatus: [405, 200],
    });
    await run();
    expect(merges).toHaveLength(2);
  });

  it.each([
    [{ detailed_merge_status: 'not_approved' }, /needs an approval/],
    [{ detailed_merge_status: 'conflict' }, /reports 'conflict'/],
    [{ state: 'closed' }, /was closed/],
    [
      {
        detailed_merge_status: 'ci_must_pass',
        head_pipeline: { status: 'failed', web_url: 'http://pipeline' },
      },
      /pipeline is failed: http:\/\/pipeline/,
    ],
  ])('stops for %j', async (state, message) => {
    mockGitLab([state]);
    await expect(run()).rejects.toThrow(message);
    expect(merges).toEqual([]);
    expect(fail).toHaveBeenCalledTimes(1);
  });

  it('stops when a file was changed on the target branch', async () => {
    mockGitLab([{ detailed_merge_status: 'mergeable' }], {
      blobOnMain: 'other',
    });
    await expect(run()).rejects.toThrow(/was changed on main/);
    expect(merges).toEqual([]);
  });

  it('stops when GitLab refuses the merge', async () => {
    mockGitLab([{ detailed_merge_status: 'mergeable' }], {
      mergeStatus: [409],
    });
    await expect(run()).rejects.toThrow(/Could not merge .*409/s);
  });

  it('times out and names the merge request', async () => {
    mockGitLab([{ detailed_merge_status: 'checking' }]);
    await expect(run({ timeoutMinutes: 0.001 })).rejects.toThrow(
      `Could not merge ${mergeRequestUrl}: it was not merged within`,
    );
  });
});

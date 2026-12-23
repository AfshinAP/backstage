import { readFile } from 'node:fs/promises';
import {
  createMockDirectory,
  mockServices,
} from '@backstage/backend-test-utils';
import { createMockActionContext } from '@backstage/plugin-scaffolder-node-test-utils';
import { createHelmValuesAuditAction } from './audit';
import { createHelmValuesPrepareAction } from './prepare';

const input = {
  jiraTicket: 'ABC-1',
  system: 'system:default/payments',
  changes: [
    { file: 'prod/values.yaml', path: ['a'], oldValue: 1, newValue: 2 },
  ],
};

describe('helm-values:prepare', () => {
  const directory = createMockDirectory();
  const action = createHelmValuesPrepareAction({
    auth: mockServices.auth(),
    discovery: mockServices.discovery(),
  });
  const createContext = () =>
    createMockActionContext({
      input: { ...input, targetPath: 'helm-values' },
      workspacePath: directory.path,
    });
  afterEach(() => jest.restoreAllMocks());

  it('writes the rendered files and returns what later steps need', async () => {
    const fetchMock = jest.spyOn(global, 'fetch').mockResolvedValue(
      Response.json({
        repoUrl: 'repo',
        projectUrl: 'project',
        targetBranch: 'main',
        baseCommit: 'abc',
        files: [{ path: 'prod/values.yaml', content: 'a: 2\n' }],
        diffs: [{ name: 'prod/values.yaml', patch: 'a patch' }],
        argocdTargets: [{ instance: 'primary', app: 'payments' }],
      }),
    );
    const ctx = createContext();
    await action.handler(ctx as any);

    const [url, init] = fetchMock.mock.calls[0];
    expect(String(url)).toMatch(
      /\/api\/helm-values\/systems\/default\/payments\/render$/,
    );
    expect(JSON.parse(String(init!.body))).toEqual({ changes: input.changes });
    await expect(
      readFile(directory.resolve('helm-values/prod/values.yaml'), 'utf8'),
    ).resolves.toBe('a: 2\n');

    const outputs = Object.fromEntries((ctx.output as jest.Mock).mock.calls);
    expect(outputs).toMatchObject({
      baseCommit: 'abc',
      files: ['prod/values.yaml'],
      diffs: [{ name: 'prod/values.yaml', patch: 'a patch' }],
      branchName: expect.stringMatching(/^helm-values\/ABC-1-/),
      description: expect.stringContaining('`a` from `1` to `2`'),
    });
  });

  it('fails when the backend denies access', async () => {
    jest.spyOn(global, 'fetch').mockResolvedValue(
      Response.json(
        {
          error: { name: 'NotAllowedError', message: 'not your system' },
          response: { statusCode: 403 },
        },
        { status: 403 },
      ),
    );
    await expect(action.handler(createContext() as any)).rejects.toThrow(
      'not your system',
    );
  });
});

describe('helm-values:audit', () => {
  it('records the ticket, the system and the changes', async () => {
    const success = jest.fn();
    const createEvent = jest.fn(async (_: unknown) => ({
      success,
      fail: jest.fn(),
    }));
    const action = createHelmValuesAuditAction({
      auditor: mockServices.auditor.mock({ createEvent }),
    });
    await action.handler(createMockActionContext({ input }) as any);
    expect(createEvent.mock.calls[0][0]).toMatchObject({ meta: input });
    expect(success).toHaveBeenCalled();
  });
});

import { mockServices } from '@backstage/backend-test-utils';
import { createMockActionContext } from '@backstage/plugin-scaffolder-node-test-utils';
import { createApprovalWaitAction } from './wait';

const diff = { source: 'Consul', name: 'a', kind: 'added', patch: 'p' };
const requirement = {
  name: 'Platform',
  approvers: ['group:default/platform'],
  minApprovals: 1,
  approvedBy: [] as string[],
};
const progress = (status: string, rest = {}) => ({
  status,
  requirements: [requirement],
  decisions: [],
  ...rest,
});

let calls: { path: string; body: any }[];
let answers: Array<object | Error>;
const logs: string[] = [];

beforeEach(() => {
  calls = [];
  answers = [];
  logs.length = 0;
  jest.spyOn(global, 'fetch').mockImplementation(async (url, init) => {
    const path = new URL(String(url)).pathname.split('/requests')[1];
    calls.push({ path, body: JSON.parse(String(init?.body)) });
    if (path === '') return Response.json({ id: 'r1' }, { status: 201 });
    if (path.endsWith('/cancel')) return new Response(null, { status: 204 });
    const answer = answers.length > 1 ? answers.shift() : answers[0];
    if (answer instanceof Error) throw answer;
    return Response.json(answer);
  });
});
afterEach(() => jest.restoreAllMocks());

const action = createApprovalWaitAction({
  appUrl: 'https://backstage.example.com/',
  auth: mockServices.auth(),
  discovery: mockServices.discovery(),
  pollIntervalMs: 1,
});
const run = async (
  input: object = {},
  options: { expiresAt?: string; signal?: AbortSignal; user?: any } = {},
) => {
  const log = (message: unknown) => logs.push(String(message));
  const ctx = createMockActionContext({
    input: {
      title: 'Change payments',
      approvals: [{ name: 'Platform', groups: ['platform'] }],
      diffs: [[diff]],
      ...input,
    } as any,
    user: 'user' in options ? options.user : { ref: 'user:default/alice' },
    logger: { info: log, warn: log, error: log, debug: log } as any,
  });
  ctx.signal = options.signal;
  ctx.getInitiatorCredentials = async () =>
    ({ principal: {}, expiresAt: options.expiresAt } as any);
  await action.handler(ctx as any);
  return Object.fromEntries((ctx.output as jest.Mock).mock.calls);
};
const paths = () => calls.map(({ path }) => path);
const inHours = (hours: number) =>
  new Date(Date.now() + hours * 3600_000).toISOString();
const hoursFromNow = (time: string) =>
  (Date.parse(time) - Date.now()) / 3600_000;

describe('approval:wait', () => {
  it('waits until the request is approved', async () => {
    answers = [
      progress('pending'),
      progress('pending'),
      progress('approved', {
        requirements: [{ ...requirement, approvedBy: ['user:default/bo'] }],
      }),
    ];
    const { summary } = await run();
    expect(summary).toBe('- Platform: user:default/bo');
    expect(paths()).toEqual(['', '/r1/poll', '/r1/poll', '/r1/poll']);
    expect(calls[0].body).toMatchObject({
      requestedBy: 'user:default/alice',
      allowSelfApproval: false,
      diffs: [diff],
    });
    expect(hoursFromNow(calls[0].body.expiresAt)).toBeCloseTo(8, 1);
    expect(logs[0]).toContain('https://backstage.example.com/approvals/r1');
    expect(logs.filter(l => l.startsWith('Missing'))).toHaveLength(1);
  });

  it('leaves out what skipped steps did not return', async () => {
    answers = [progress('approved')];
    // eslint-disable-next-line no-sparse-arrays
    const holes = [, 'system:default/a', ''];
    await run({
      approvals: [{ name: 'Owner', ownerOf: holes }],
      // eslint-disable-next-line no-sparse-arrays
      diffs: [, [diff], '', null],
    });
    expect(calls[0].body.approvals[0].ownerOf).toEqual(['system:default/a']);
    expect(calls[0].body.diffs).toEqual([diff]);
  });

  it('fails when the request is rejected or expires', async () => {
    answers = [
      progress('rejected', {
        decisions: [{ user: 'bo', decision: 'reject', comment: 'no' }],
      }),
    ];
    await expect(run()).rejects.toThrow('Rejected by bo: no');
    answers = [progress('expired')];
    await expect(run()).rejects.toThrow(
      'expired. Missing approvals: Platform (group:default/platform, 0 of 1)',
    );
  });

  it('cancels the request with the task', async () => {
    answers = [progress('pending')];
    const controller = new AbortController();
    setTimeout(() => controller.abort(), 50);
    await expect(run({}, { signal: controller.signal })).rejects.toThrow();
    expect(paths().pop()).toBe('/r1/cancel');
  });

  it('survives short outages, but not long ones', async () => {
    answers = [new Error('down'), new Error('down'), progress('approved')];
    await run();
    answers = [new Error('down')];
    await expect(run()).rejects.toThrow('down');
    expect(paths().pop()).toBe('/r1/cancel');
  });

  it('ends before the login of the user does', async () => {
    answers = [progress('approved')];
    await run({}, { expiresAt: inHours(3) });
    expect(hoursFromNow(calls[0].body.expiresAt)).toBeCloseTo(2.5, 1);
    await run({ timeout: { hours: 1 } }, { expiresAt: inHours(3) });
    calls = [];
    await expect(run({}, { expiresAt: inHours(0.7) })).rejects.toThrow(
      'Your login ends too soon',
    );
    expect(calls).toEqual([]);
  });

  it('refuses to wait without changes or a user', async () => {
    await expect(run({ diffs: [null, []] })).rejects.toThrow('no changes');
    await expect(run({}, { user: undefined })).rejects.toThrow('signed-in');
    expect(calls).toEqual([]);
  });
});

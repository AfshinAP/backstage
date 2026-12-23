import { mockApis, renderInTestApp } from '@backstage/frontend-test-utils';
import {
  EntityProvider,
  entityRouteRef,
} from '@backstage/plugin-catalog-react';
import type {
  ComponentWorkloads,
  PodInfo,
  Workload,
} from '@internal/backstage-plugin-kubernetes-workloads-common';
import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import workloadsModule from '..';
import { type WorkloadsApi, workloadsApiRef, WorkloadsClient } from '../api';
import { hasWorkloads } from '../module';
import { KubernetesTab } from './KubernetesTab';
import { MAX_LENGTH } from './LogsDialog';
import { INTERVAL_MS, ROLLOUT_INTERVAL_MS } from './useWorkloads';

/** Stands in for xterm, which needs a real browser. */
const mockTerminal = {
  cols: 80,
  rows: 24,
  options: {} as { disableStdin?: boolean },
  type: (_: string) => {},
  loadAddon: jest.fn(),
  open: jest.fn(),
  focus: jest.fn(),
  write: jest.fn(),
  dispose: jest.fn(),
  onResize: jest.fn(),
  onData: (listener: (text: string) => void) => {
    mockTerminal.type = listener;
  },
};
jest.mock('@xterm/xterm', () => ({ Terminal: jest.fn(() => mockTerminal) }));
jest.mock('@xterm/addon-fit', () => ({
  FitAddon: jest.fn(() => ({ fit: jest.fn() })),
}));

/** The real one only draws the lines that fit, and jsdom has no sizes. */
jest.mock('@backstage/core-components', () => ({
  ...jest.requireActual('@backstage/core-components'),
  LogViewer: ({ text }: { text: string }) => (
    <pre data-testid="log">{text}</pre>
  ),
}));

class FakeSocket {
  readyState: number = WebSocket.OPEN;
  onopen = () => {};
  onclose = () => {};
  onmessage = (_: { data: unknown }) => {};
  send = jest.fn();
  close = jest.fn();
}

const WEB = 'component:default/web';
const CAN = {
  restart: true,
  exec: true,
  logs: true,
  objects: true,
  reveal: true,
};
const NOTHING = {
  restart: false,
  exec: false,
  logs: false,
  objects: false,
  reveal: false,
};
const pod = (name: string, extra: Partial<PodInfo> = {}): PodInfo => ({
  cluster: 'main',
  namespace: 'pay',
  name,
  state: 'running',
  isOutdated: false,
  createdAt: '2026-01-01T00:00:00Z',
  node: 'node-1',
  initContainers: [],
  containers: [
    {
      name: 'main',
      image: 'nginx:1',
      status: 'Running',
      isRunning: true,
      isReady: true,
      restarts: 3,
    },
  ],
  ...extra,
});
const workload = (extra: Partial<Workload> = {}): Workload => ({
  cluster: 'main',
  namespace: 'pay',
  kind: 'Deployment',
  name: 'web',
  desired: 2,
  ready: 2,
  updated: 2,
  rollout: 'complete',
  pods: [pod('web-a'), pod('web-b')],
  ...extra,
});
const component = (
  extra: Partial<ComponentWorkloads> = {},
): ComponentWorkloads => ({
  entityRef: WEB,
  title: 'web',
  can: CAN,
  workloads: [workload()],
  otherPods: [],
  problems: [],
  ...extra,
});

const api: jest.Mocked<WorkloadsApi> = {
  list: jest.fn(),
  restart: jest.fn(),
  openShell: jest.fn(),
  openCli: jest.fn(),
  readLogs: jest.fn(),
  listObjects: jest.fn(),
  getYaml: jest.fn(),
  revealSecret: jest.fn(),
};
const answer = (...components: ComponentWorkloads[]) =>
  api.list.mockResolvedValue({ components, cli: [] });
const entity = (kind = 'Component', annotations = {}) => ({
  apiVersion: 'backstage.io/v1alpha1',
  kind,
  metadata: { name: kind === 'System' ? 'shop' : 'web', annotations },
});
const render = (kind?: string) =>
  renderInTestApp(
    <EntityProvider entity={entity(kind)}>
      <KubernetesTab />
    </EntityProvider>,
    {
      apis: [[workloadsApiRef, api]],
      mountedRoutes: { '/catalog/:namespace/:kind/:name': entityRouteRef },
    },
  );
const button = (name: string | RegExp) => screen.findByRole('button', { name });

beforeEach(() => {
  jest.clearAllMocks();
  mockTerminal.options = {};
  global.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  answer(component());
  api.restart.mockResolvedValue(undefined);
});

it('replaces the tab of the core plugin', () => {
  expect(workloadsModule.pluginId).toBe('kubernetes');
  const id = 'backstage.io/kubernetes-id';
  const selector = 'backstage.io/kubernetes-label-selector';
  expect(hasWorkloads(entity('System'))).toBe(true);
  expect(hasWorkloads(entity('Component', { [id]: 'web' }))).toBe(true);
  expect(hasWorkloads(entity('Component', { [selector]: 'a=b' }))).toBe(true);
  expect(hasWorkloads(entity('Component'))).toBe(false);
  expect(hasWorkloads(entity('API', { [id]: 'web' }))).toBe(false);
});

describe('pods', () => {
  it('shows one shape for each pod with its state', async () => {
    answer(
      component({
        workloads: [
          workload({
            rollout: 'progressing',
            updated: 1,
            ready: 1,
            pods: [
              pod('old', { state: 'terminating', isOutdated: true }),
              pod('new'),
              pod('bad', { state: 'failing', reason: 'ImagePullBackOff' }),
            ],
          }),
        ],
        otherPods: [pod('job', { state: 'completed' })],
      }),
    );
    render();
    const old = await button('old: Terminating, old version');
    const fresh = await button('new: Running');
    await button('bad: Failing (ImagePullBackOff)');
    expect(old.querySelector('polygon')).toHaveAttribute('fill', 'none');
    expect(fresh.querySelector('polygon')).not.toHaveAttribute('fill', 'none');
    expect(screen.getByRole('status')).toHaveTextContent(
      'Replacing pods: 1 of 2 updated, 1 ready',
    );
    expect(screen.getByText('1 failing')).toBeInTheDocument();
    expect(await button('Restart')).toBeDisabled();
    const others = screen.getByRole('group', { name: 'Other pods' });
    expect(
      within(others).getByRole('button', { name: 'job: Completed' }),
    ).toBeInTheDocument();
  });

  it('shows details, also when the pod is gone', async () => {
    render();
    await userEvent.click(await button('web-a: Running'));
    const dialog = await screen.findByRole('dialog', { name: 'web-a' });
    expect(within(dialog).getByText('nginx:1')).toBeInTheDocument();
    expect(within(dialog).getByText('3 restarts')).toBeInTheDocument();
    answer(component({ workloads: [workload({ pods: [] })] }));
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    expect(
      await within(dialog).findByText('This pod does not exist any more.'),
    ).toBeInTheDocument();
  });

  it('refreshes soon during a rollout and keeps the last state', async () => {
    const rolling = component({
      workloads: [workload({ rollout: 'progressing' })],
    });
    api.list
      .mockResolvedValueOnce({ components: [rolling], cli: [] })
      .mockRejectedValueOnce(new Error('cluster is away'));
    render();
    await screen.findByText(/^Replacing pods/);
    const options = { timeout: ROLLOUT_INTERVAL_MS * 2 };
    await screen.findByText('cluster is away', undefined, options);
    expect(await button('web-a: Running')).toBeInTheDocument();
    expect(ROLLOUT_INTERVAL_MS * 2).toBeLessThan(INTERVAL_MS);
  });

  it('explains problems', async () => {
    api.list.mockRejectedValue(new Error('may not use the namespace'));
    render();
    expect(
      await screen.findByText('may not use the namespace'),
    ).toBeInTheDocument();
  });
});

describe('system', () => {
  it('groups the workloads by component', async () => {
    answer(
      component({
        entityRef: 'component:default/api',
        title: 'api',
        can: NOTHING,
        workloads: [workload({ name: 'api' })],
      }),
      component(),
      component({
        entityRef: 'component:default/bad',
        title: 'bad',
        workloads: [],
        problems: ['not allowed here'],
      }),
    );
    render('System');
    expect(await screen.findByRole('link', { name: 'api' })).toBeVisible();
    expect(screen.getByText('not allowed here')).toBeInTheDocument();
    const restarts = screen.getAllByRole('button', { name: 'Restart' });
    expect(restarts).toHaveLength(1);
    await userEvent.click(restarts[0]);
    await userEvent.click(
      within(await screen.findByRole('dialog')).getByRole('button', {
        name: 'Restart',
      }),
    );
    // Permissions are those of the component, not of the system.
    expect(api.restart).toHaveBeenCalledWith(WEB, {
      cluster: 'main',
      kind: 'Deployment',
      name: 'web',
    });
  });

  it('has a message if there is nothing to show', async () => {
    answer();
    render('System');
    expect(
      await screen.findByText(/No component of this system/),
    ).toBeVisible();
  });
});

describe('restart', () => {
  it('asks first, then refreshes', async () => {
    render();
    await userEvent.click(await button('Restart'));
    const dialog = await screen.findByRole('dialog', { name: 'Restart web?' });
    expect(api.restart).not.toHaveBeenCalled();
    const loads = api.list.mock.calls.length;
    await userEvent.click(
      within(dialog).getByRole('button', { name: 'Restart' }),
    );
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(api.restart).toHaveBeenCalledTimes(1);
    await waitFor(() =>
      expect(api.list.mock.calls.length).toBeGreaterThan(loads),
    );
  });

  it('shows why it failed', async () => {
    api.restart.mockRejectedValue(new Error('rollouts are paused'));
    render();
    await userEvent.click(await button('Restart'));
    const dialog = await screen.findByRole('dialog');
    await userEvent.click(
      within(dialog).getByRole('button', { name: 'Restart' }),
    );
    expect(
      await within(dialog).findByText('rollouts are paused'),
    ).toBeInTheDocument();
  });

  it('is hidden without permission, like the rest', async () => {
    answer(component({ can: NOTHING }));
    render();
    await userEvent.click(await button('web-a: Running'));
    await screen.findByRole('dialog');
    expect(screen.queryByText('Restart')).toBeNull();
    expect(screen.queryByText('Open terminal')).toBeNull();
    expect(screen.queryByText('Logs')).toBeNull();
    expect(screen.queryByText('View YAML')).toBeNull();
    expect(screen.queryByText('Other objects')).toBeNull();
  });
});

describe('terminal', () => {
  let socket: FakeSocket;
  beforeEach(() => {
    socket = new FakeSocket();
    api.openShell.mockResolvedValue(socket as unknown as WebSocket);
  });
  const open = async () => {
    render();
    await userEvent.click(await button('web-a: Running'));
    await userEvent.click(await button('Open terminal in main'));
    await screen.findByTestId('terminal');
    await waitFor(() => expect(api.openShell).toHaveBeenCalled());
    await act(async () => {
      socket.onopen();
      socket.onmessage({ data: '{"type":"ready"}' });
    });
  };
  const message = (data: object) =>
    act(async () => socket.onmessage({ data: JSON.stringify(data) }));

  it('sends what is typed and shows the output', async () => {
    await open();
    expect(api.openShell).toHaveBeenCalledWith({
      entityRef: WEB,
      cluster: 'main',
      pod: 'web-a',
      container: 'main',
    });
    expect(socket.send).toHaveBeenCalledWith(
      '{"type":"resize","cols":80,"rows":24}',
    );
    mockTerminal.type('ü');
    expect([...socket.send.mock.lastCall![0]]).toEqual([0xc3, 0xbc]);
    socket.send.mockClear();
    mockTerminal.type('x'.repeat(150_000));
    expect(socket.send).toHaveBeenCalledTimes(3);
    socket.onmessage({ data: new Uint8Array([36]).buffer });
    expect(mockTerminal.write).toHaveBeenCalledWith(new Uint8Array([36]));
    await userEvent.click(await button('Close terminal'));
    await waitFor(() => expect(socket.close).toHaveBeenCalled());
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('says why it has ended and can reconnect', async () => {
    await open();
    await message({ type: 'end', message: 'no input', isError: false });
    await act(async () => socket.onclose());
    expect(screen.getByText('no input')).toBeInTheDocument();
    expect(screen.queryByText('The connection was lost')).toBeNull();
    expect(mockTerminal.options.disableStdin).toBe(true);
    await userEvent.click(await button('Reconnect'));
    await waitFor(() => expect(api.openShell).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.queryByText('no input')).toBeNull());
  });

  it('notices a lost connection', async () => {
    await open();
    await act(async () => socket.onclose());
    expect(screen.getByText('The connection was lost')).toBeInTheDocument();
  });
});

describe('kubectl and k9s', () => {
  const socket = new FakeSocket();
  const view = { namespace: 'pay', level: 'view' as const };
  const edit = { namespace: 'shop', level: 'edit' as const };
  beforeEach(() => {
    api.openCli.mockResolvedValue(socket as unknown as WebSocket);
  });

  it('opens for all namespaces of a system', async () => {
    api.list.mockResolvedValue({
      components: [component()],
      cli: [{ cluster: 'main', namespaces: [view, edit] }],
    });
    render('System');
    expect(await screen.findByText('pay (view), shop (edit)')).toBeVisible();
    await userEvent.click(await button('k9s'));
    expect(await screen.findByText(/Starting k9s/)).toBeInTheDocument();
    await waitFor(() =>
      expect(api.openCli).toHaveBeenCalledWith({
        entityRef: 'system:default/shop',
        cluster: 'main',
        tool: 'k9s',
      }),
    );
    await act(async () => socket.onmessage({ data: '{"type":"ready"}' }));
    expect(screen.queryByText(/Starting k9s/)).toBeNull();
    await userEvent.click(await button('Close terminal'));
    await waitFor(() => expect(socket.close).toHaveBeenCalled());
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('asks for the cluster if there are several', async () => {
    api.list.mockResolvedValue({
      components: [component()],
      cli: ['main', 'other'].map(cluster => ({ cluster, namespaces: [view] })),
    });
    render();
    await userEvent.click(await button('kubectl'));
    await userEvent.click(
      await screen.findByRole('menuitem', { name: /other/ }),
    );
    await waitFor(() =>
      expect(api.openCli).toHaveBeenCalledWith({
        entityRef: WEB,
        cluster: 'other',
        tool: 'kubectl',
      }),
    );
  });

  it('is hidden without access', async () => {
    render();
    await button('Restart');
    expect(screen.queryByRole('button', { name: 'kubectl' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'k9s' })).toBeNull();
  });
});

describe('logs', () => {
  type Options = Parameters<WorkloadsApi['readLogs']>[2];
  let streams: (Options & { end: () => void; fail: (e: Error) => void })[];
  beforeEach(() => {
    streams = [];
    api.readLogs.mockImplementation(
      (_ref, _request, options) =>
        new Promise((end, fail) => {
          streams.push({ ...options, end, fail });
          options.onOpen();
        }),
    );
  });
  const open = async (extra: Partial<PodInfo> = {}) => {
    answer(component({ workloads: [workload({ pods: [pod('a', extra)] })] }));
    render();
    await userEvent.click(await button('a: Running'));
    await userEvent.click(await button('Logs of main'));
    await screen.findByText('Nothing has been logged.');
  };
  const follow = () => screen.getByRole('switch', { name: 'Follow' });

  it('follows, and keeps the text when following is switched off', async () => {
    await open();
    expect(api.readLogs.mock.lastCall!.slice(0, 2)).toEqual([
      WEB,
      {
        cluster: 'main',
        pod: 'a',
        container: 'main',
        previous: false,
        follow: true,
      },
    ]);
    act(() => streams[0].onText('one\n'));
    act(() => streams[0].onText('two\n'));
    await waitFor(() =>
      expect(screen.getByTestId('log')).toHaveTextContent('one two'),
    );
    await userEvent.click(follow());
    expect(streams[0].signal.aborted).toBe(true);
    expect(streams).toHaveLength(1);
    expect(screen.getByTestId('log')).toHaveTextContent('one two');
    await userEvent.click(follow());
    expect(streams).toHaveLength(2);
    // Goes back to the pod
    await userEvent.click(await button('Close logs'));
    expect(streams[1].signal.aborted).toBe(true);
    expect(await screen.findByRole('dialog', { name: 'a' })).toBeVisible();
  });

  it('shows the log from before a restart', async () => {
    await open();
    await userEvent.click(
      screen.getByRole('switch', { name: 'Before the last restart' }),
    );
    expect(api.readLogs.mock.lastCall![1]).toMatchObject({
      previous: true,
      follow: false,
    });
    expect(follow()).toBeDisabled();
  });

  it('says why it has stopped and can load again', async () => {
    await open();
    await act(async () => streams[0].fail(new Error('waiting to start')));
    expect(screen.getByText('waiting to start')).toBeInTheDocument();
    await userEvent.click(await button('Load again'));
    await waitFor(() => expect(streams).toHaveLength(2));
    expect(screen.queryByText('waiting to start')).toBeNull();
    await act(async () => streams[1].end());
    expect(screen.getByText('No more lines')).toBeInTheDocument();
  });

  it('drops the oldest lines of a very long log', async () => {
    await open();
    await act(async () => {
      streams[0].onText(`oldest\n${'x'.repeat(MAX_LENGTH)}\nlatest`);
      streams[0].end();
    });
    const { textContent } = screen.getByTestId('log');
    expect(textContent!.length).toBeLessThan(MAX_LENGTH);
    expect(textContent!.endsWith('latest')).toBe(true);
  });
});

describe('objects', () => {
  const secret = {
    cluster: 'main',
    apiVersion: 'v1',
    plural: 'secrets',
    kind: 'Secret',
    name: 'keys',
  };
  beforeEach(() => {
    api.listObjects.mockResolvedValue({
      objects: [secret],
      problems: ['no jobs'],
    });
    api.getYaml.mockResolvedValue({ yaml: 'kind: Something' });
    api.revealSecret.mockResolvedValue({
      values: [
        { key: 'password', value: 'hunter2', bytes: 7 },
        { key: 'keystore', bytes: 3 },
      ],
    });
  });
  const openSecret = async () => {
    render();
    await userEvent.click(await button('Other objects'));
    await userEvent.click(await button('View YAML of Secret keys'));
    return screen.findByRole('dialog', { name: 'Secret keys' });
  };

  it('are loaded when the section is opened', async () => {
    render();
    const section = await button('Other objects');
    expect(api.listObjects).not.toHaveBeenCalled();
    await userEvent.click(section);
    expect(await screen.findByText('keys')).toBeInTheDocument();
    expect(screen.getByText('no jobs')).toBeInTheDocument();
    expect(api.listObjects).toHaveBeenCalledWith(WEB);
  });

  it('shows workloads and pods as YAML', async () => {
    render();
    await userEvent.click(await button('View YAML of Deployment web'));
    const dialog = await screen.findByRole('dialog', {
      name: 'Deployment web',
    });
    await waitFor(() => expect(dialog).toHaveTextContent('kind: Something'));
    expect(api.getYaml).toHaveBeenCalledWith(WEB, {
      cluster: 'main',
      apiVersion: 'apps/v1',
      plural: 'deployments',
      name: 'web',
    });
    await userEvent.click(within(dialog).getByText('Close'));
    await userEvent.click(await button('web-a: Running'));
    await userEvent.click(await button('View YAML'));
    await screen.findByRole('dialog', { name: 'Pod web-a' });
    expect(api.getYaml).toHaveBeenLastCalledWith(
      WEB,
      expect.objectContaining({ plural: 'pods', name: 'web-a' }),
    );
  });

  it('reveals the values of a secret on request', async () => {
    api.revealSecret.mockRejectedValueOnce(new Error('cluster is away'));
    const dialog = await openSecret();
    await userEvent.click(await button('Reveal values'));
    expect(await screen.findByText('cluster is away')).toBeInTheDocument();
    expect(dialog).not.toHaveTextContent('hunter2');
    await userEvent.click(await button('Reveal values'));
    expect(await screen.findByText('hunter2')).toBeInTheDocument();
    expect(screen.getByText('3 bytes that are not text')).toBeInTheDocument();
    expect(api.revealSecret).toHaveBeenCalledWith(WEB, {
      cluster: 'main',
      name: 'keys',
    });
  });

  it('needs permission to reveal', async () => {
    answer(component({ can: { ...CAN, reveal: false } }));
    const dialog = await openSecret();
    await waitFor(() => expect(dialog).toHaveTextContent('kind: Something'));
    expect(screen.queryByText('Reveal values')).toBeNull();
  });
});

it('reads a log in parts', async () => {
  const bytes = new TextEncoder().encode('aü');
  const parts = [bytes.slice(0, 2), bytes.slice(2)];
  const read = async () => ({ done: !parts.length, value: parts.shift() });
  const fetch = jest.fn().mockResolvedValue({
    ok: true,
    body: { getReader: () => ({ read }) },
  });
  const client = new WorkloadsClient({
    discoveryApi: mockApis.discovery({ baseUrl: 'https://portal' }),
    fetchApi: { fetch },
    identityApi: mockApis.identity(),
  });
  const texts: string[] = [];
  const { signal } = new AbortController();
  await client.readLogs(
    WEB,
    { cluster: 'c', pod: 'p', container: 'm', previous: false, follow: true },
    { signal, onOpen: () => {}, onText: text => texts.push(text) },
  );
  expect(texts.join('')).toBe('aü');
  expect(fetch).toHaveBeenCalledWith(
    'https://portal/api/kubernetes/workloads/component/default/web/logs?cluster=c&pod=p&container=m&previous=false&follow=true',
    { signal },
  );
});

it('passes the token without putting it in the URL', async () => {
  const create = jest.fn();
  const original = global.WebSocket;
  global.WebSocket = jest.fn((...args) => {
    create(...args.map(String));
    return {};
  }) as any;
  const client = new WorkloadsClient({
    discoveryApi: mockApis.discovery({ baseUrl: 'https://portal' }),
    fetchApi: { fetch: jest.fn() },
    identityApi: mockApis.identity({ token: 'secret' }),
  });
  await client.openShell({
    entityRef: WEB,
    cluster: 'main',
    pod: 'web-a',
    container: 'main',
  });
  global.WebSocket = original;
  expect(create).toHaveBeenCalledWith(
    'wss://portal/api/kubernetes/workloads/exec?entityRef=component%3Adefault%2Fweb&cluster=main&pod=web-a&container=main',
    'secret',
  );
});

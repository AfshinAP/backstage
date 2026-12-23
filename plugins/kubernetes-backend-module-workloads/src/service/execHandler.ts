import type {
  AuthService,
  HttpRouterServiceWebSocketContext,
  LoggerService,
} from '@backstage/backend-plugin-api';
import { toError } from '@backstage/errors';
import {
  CLI_TOOLS,
  type ExecServerMessage,
} from '@internal/backstage-plugin-kubernetes-workloads-common';
import { type RawData, WebSocket, WebSocketServer } from 'ws';
import { z } from 'zod';
import type { WorkloadsConfig } from './config';
import type {
  OpenTerminal,
  UserCredentials,
  WorkloadsService,
} from './WorkloadsService';

const MAX_MESSAGE_BYTES = 1024 * 1024;
/** With more than this waiting to be sent, the other side has to wait. */
const MAX_BUFFERED_BYTES = 1024 * 1024;
const HANG_UP_STEP_MS = 500;
const PING_INTERVAL_MS = 30_000;

// Kubernetes starts every message with the number of its channel.
const STDIN = 0;
const STDOUT = 1;
const STDERR = 2;
const STATUS = 3;
const RESIZE = 4;

const cliSchema = z.object({
  entityRef: z.string().min(1),
  cluster: z.string().min(1),
  tool: z.enum(CLI_TOOLS),
});
const execSchema = z.object({
  entityRef: z.string().min(1),
  cluster: z.string().min(1),
  pod: z.string().min(1),
  container: z.string().min(1),
});
const resizeSchema = z.object({
  type: z.literal('resize'),
  cols: z.number().int().min(1).max(1000),
  rows: z.number().int().min(1).max(1000),
});
type End = { message: string; isError: boolean };

type Messages = { ended: string; missing: string };
type Options = {
  auth: AuthService;
  config: WorkloadsConfig;
  logger: LoggerService;
  workloads: WorkloadsService;
};

/** For a shell in a container of a Component. */
export const createExecHandler = (options: Options) =>
  createTerminalHandler({
    ...options,
    schema: execSchema,
    open: (target, credentials) =>
      options.workloads.openShell(target, credentials),
    messages: {
      ended: 'The shell has ended',
      missing: 'This container has no shell',
    },
  });

/** For kubectl and k9s. */
export const createCliHandler = (options: Options) =>
  createTerminalHandler({
    ...options,
    schema: cliSchema,
    open: (target, credentials) =>
      options.workloads.openCli(target, credentials),
    messages: {
      ended: 'The session has ended',
      missing: 'The image for terminals has no shell',
    },
  });

/** Connects the terminal in the browser to a program in a container. */
function createTerminalHandler<T extends z.ZodTypeAny>(
  options: Omit<Options, 'workloads'> & {
    schema: T;
    open: (
      target: z.output<T>,
      credentials: UserCredentials,
    ) => Promise<OpenTerminal>;
    messages: Messages;
  },
) {
  const { auth, config, logger, schema, open, messages } = options;
  const server = new WebSocketServer({
    noServer: true,
    clientTracking: false,
    maxPayload: MAX_MESSAGE_BYTES,
    // Set in the handler, to only answer with the token that was accepted.
    handleProtocols: (_, request) =>
      (request as { authProtocol?: string }).authProtocol ?? false,
  });

  return async (context: HttpRouterServiceWebSocketContext): Promise<void> => {
    const { request, socket, head, credentials, authProtocol } = context;
    if (!auth.isPrincipal(credentials, 'user')) {
      socket.end(
        'HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n',
        () => socket.destroy(),
      );
      return;
    }
    const url = new URL(request.url ?? '/', 'http://localhost');
    const target = schema.safeParse(Object.fromEntries(url.searchParams));

    const client = await new Promise<WebSocket>(resolve =>
      server.handleUpgrade(
        Object.assign(request, { authProtocol }),
        socket,
        head,
        resolve,
      ),
    );
    client.on('error', error =>
      logger.debug(`Terminal connection failed: ${error.message}`),
    );
    // Browsers cannot read the status of a refused connection, so problems are
    // sent as a message.
    if (!target.success) {
      finish(client, { message: 'Invalid request', isError: true });
      return;
    }
    try {
      await connect(client, () => open(target.data, credentials));
    } catch (error) {
      finish(client, { message: toError(error).message, isError: true });
    }
  };

  async function connect(
    client: WebSocket,
    openShell: () => Promise<OpenTerminal>,
  ) {
    keepAlive(client);
    // Filled in when the shell is connected
    const session: { shell?: WebSocket; onActivity?: () => void } = {};
    let size: Buffer | undefined;
    client.on('message', (data, isBinary) => {
      if (isBinary) {
        if (session.shell?.readyState !== WebSocket.OPEN) return;
        session.onActivity?.();
        forward(client, session.shell, frame(STDIN, toBuffer(data)));
        return;
      }
      size = toResize(data) ?? size;
      if (size && session.shell?.readyState === WebSocket.OPEN) {
        session.shell.send(size);
      }
    });

    const opened = await openShell();
    const { shell } = opened;
    session.shell = shell;

    let isEnded = false;
    const timers: NodeJS.Timeout[] = [];
    const end = (result: End) => {
      if (isEnded) return;
      isEnded = true;
      timers.forEach(clearInterval);
      finish(client, result);
      hangUp(shell);
      opened
        .onEnd(result.message)
        .catch(error => logger.error('Could not record a terminal', error));
    };

    client.on('close', () =>
      end({ message: 'The terminal was closed', isError: false }),
    );
    shell.on('close', () =>
      end({ message: 'The connection to the pod was lost', isError: true }),
    );
    shell.on('message', data => {
      const bytes = toBuffer(data);
      if (bytes[0] === STDOUT || bytes[0] === STDERR) {
        if (bytes.length > 1) forward(shell, client, bytes.subarray(1));
      } else if (bytes[0] === STATUS) {
        end(toEnd(bytes.subarray(1).toString('utf8'), messages));
      }
    });
    // The browser may have left while the shell was opened.
    if (client.readyState !== WebSocket.OPEN) {
      shell.resume();
      end({ message: 'The terminal was closed', isError: false });
      return;
    }

    const minutes = (ms: number) => Math.max(1, Math.round(ms / 60_000));
    const idle = setTimeout(
      () =>
        end({
          message: `Closed after ${minutes(
            config.idleTimeoutMs,
          )} minutes without input`,
          isError: false,
        }),
      config.idleTimeoutMs,
    );
    session.onActivity = () => {
      if (!isEnded) idle.refresh();
    };
    timers.push(
      idle,
      setTimeout(
        () =>
          end({
            message: `Closed after the maximum of ${minutes(
              config.maxDurationMs,
            )} minutes`,
            isError: false,
          }),
        config.maxDurationMs,
      ),
    );
    if (size) shell.send(size);
    send(client, { type: 'ready' });
    shell.resume();
  }
}

/**
 * Finds lost connections, and keeps proxies from closing quiet ones, also while
 * a pod is still starting.
 */
function keepAlive(client: WebSocket) {
  let isAlive = true;
  client.on('pong', () => {
    isAlive = true;
  });
  const timer = setInterval(() => {
    if (!isAlive) {
      client.terminate();
      return;
    }
    isAlive = false;
    client.ping();
  }, PING_INTERVAL_MS);
  client.on('close', () => clearInterval(timer));
}

/** Sends data on, and stops reading while the receiver is too slow. */
function forward(from: WebSocket, to: WebSocket, data: Buffer) {
  if (to.readyState !== WebSocket.OPEN) return;
  to.send(data, { binary: true }, () => {
    if (from.isPaused && to.bufferedAmount < MAX_BUFFERED_BYTES) from.resume();
  });
  if (to.bufferedAmount >= MAX_BUFFERED_BYTES) from.pause();
}

/**
 * Closing the connection alone leaves the shell running in the container, so it
 * is asked to exit first.
 */
function hangUp(shell: WebSocket) {
  shell.resume();
  const steps = [
    () => shell.send(frame(STDIN, Buffer.from('\x03'))), // Ctrl+C
    // Ctrl+D is lost if it arrives before the shell has its terminal back from
    // the command that was stopped.
    () => shell.send(frame(STDIN, Buffer.from('\x04'))),
    () => shell.close(),
  ];
  const next = () => {
    if (shell.readyState !== WebSocket.OPEN) return;
    steps.shift()?.();
    if (steps.length) setTimeout(next, HANG_UP_STEP_MS);
  };
  next();
}

function finish(client: WebSocket, end: End) {
  if (client.readyState !== WebSocket.OPEN) return;
  client.resume();
  send(client, { type: 'end', ...end });
  client.close();
}

function send(client: WebSocket, message: ExecServerMessage) {
  client.send(JSON.stringify(message));
}

function frame(channel: number, data: Buffer): Buffer {
  return Buffer.concat([Buffer.from([channel]), data]);
}

function toBuffer(data: RawData): Buffer {
  if (Array.isArray(data)) return Buffer.concat(data);
  return Buffer.isBuffer(data) ? data : Buffer.from(data);
}

function toResize(data: RawData): Buffer | undefined {
  try {
    const { cols, rows } = resizeSchema.parse(JSON.parse(String(data)));
    return frame(
      RESIZE,
      Buffer.from(JSON.stringify({ Width: cols, Height: rows })),
    );
  } catch {
    return undefined;
  }
}

/** Kubernetes sends a status when the shell has ended or did not start. */
function toEnd(text: string, messages: Messages): End {
  let status: { status?: string; reason?: string; message?: string } = {};
  try {
    status = JSON.parse(text);
  } catch {
    // Handled as an unknown problem below
  }
  // The exit code is the one of the last command, so it is not a problem.
  if (status.status === 'Success' || status.reason === 'NonZeroExitCode') {
    return { message: messages.ended, isError: false };
  }
  const message = status.message ?? 'unknown problem';
  return {
    message: /no such file|not found/i.test(message)
      ? messages.missing
      : `The shell could not be started: ${message}`,
    isError: true,
  };
}

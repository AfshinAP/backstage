import '@xterm/xterm/css/xterm.css';
import {
  Alert,
  Button,
  Dialog,
  DialogBody,
  DialogFooter,
  DialogHeader,
  Flex,
  Text,
} from '@backstage/ui';
import type {
  ExecClientMessage,
  ExecServerMessage,
} from '@internal/backstage-plugin-kubernetes-workloads-common';
import { FitAddon } from '@xterm/addon-fit';
import { Terminal } from '@xterm/xterm';
import { useEffect, useRef, useState } from 'react';

/** The backend refuses messages of more than 1 MB, for example when pasting. */
const CHUNK_BYTES = 64 * 1024;

type End = { message: string; isError: boolean };
type State = 'connecting' | 'ready' | End;

export type TerminalSession = {
  title: string;
  /** Shown until it is connected. */
  startMessage?: string;
  /** Called again to reconnect. */
  connect: () => Promise<WebSocket>;
};

export const TerminalDialog = (props: {
  /** Has to stay the same object while the dialog is open. */
  target: TerminalSession;
  onClose: () => void;
}) => {
  const { target, onClose } = props;
  const { title, startMessage } = target;
  const element = useRef<HTMLDivElement>(null);
  const [session, setSession] = useState(0);
  const [state, setState] = useState<State>('connecting');

  useEffect(() => {
    let isClosed = false;
    let socket: WebSocket | undefined;
    const terminal = new Terminal({ cursorBlink: true, fontSize: 13 });
    const fit = new FitAddon();
    terminal.loadAddon(fit);
    terminal.open(element.current!);
    setState('connecting');

    const isOpen = () => socket?.readyState === WebSocket.OPEN;
    const end = (result: End) => {
      if (isClosed) return;
      terminal.options.disableStdin = true;
      // The first reason is the actual one.
      setState(last => (typeof last === 'string' ? result : last));
    };
    const resize = ({ cols, rows }: { cols: number; rows: number }) => {
      const message: ExecClientMessage = { type: 'resize', cols, rows };
      if (isOpen()) socket!.send(JSON.stringify(message));
    };
    terminal.onResize(resize);
    terminal.onData(text => {
      const bytes = new TextEncoder().encode(text);
      for (let i = 0; i < bytes.length && isOpen(); i += CHUNK_BYTES) {
        socket!.send(bytes.slice(i, i + CHUNK_BYTES));
      }
    });
    const observer = new ResizeObserver(() => fit.fit());
    observer.observe(element.current!);

    target.connect().then(
      opened => {
        if (isClosed) {
          opened.close();
          return;
        }
        socket = opened;
        socket.onopen = () => resize(terminal);
        socket.onmessage = ({ data }) => {
          if (typeof data !== 'string') {
            terminal.write(new Uint8Array(data));
            return;
          }
          const message: ExecServerMessage = JSON.parse(data);
          if (message.type === 'end') {
            end(message);
          } else {
            setState('ready');
            terminal.focus();
          }
        };
        socket.onclose = () =>
          end({ message: 'The connection was lost', isError: true });
      },
      (error: Error) => end({ message: error.message, isError: true }),
    );

    return () => {
      isClosed = true;
      observer.disconnect();
      socket?.close();
      terminal.dispose();
    };
  }, [target, session]);

  return (
    <Dialog
      isOpen
      width="min(1100px, 95vw)"
      height="min(700px, 90vh)"
      // Programs in the terminal need the Escape key.
      isKeyboardDismissDisabled
      isDismissable={false}
      onOpenChange={isOpen => !isOpen && onClose()}
    >
      <DialogHeader>{title}</DialogHeader>
      <DialogBody>
        <Flex direction="column" gap="3" style={{ height: '100%' }}>
          {typeof state === 'object' && (
            <Alert
              status={state.isError ? 'danger' : 'info'}
              icon
              title={
                state.isError ? 'The terminal is not available' : 'Disconnected'
              }
              description={state.message}
            />
          )}
          {state === 'connecting' && startMessage && (
            <Text role="status">{startMessage}</Text>
          )}
          <div
            ref={element}
            data-testid="terminal"
            style={{
              flex: 1,
              minHeight: 0,
              overflow: 'hidden',
              padding: 8,
              background: '#000',
            }}
          />
        </Flex>
      </DialogBody>
      <DialogFooter>
        {typeof state === 'object' && (
          <Button onPress={() => setSession(session + 1)}>Reconnect</Button>
        )}
        <Button variant="secondary" onPress={onClose}>
          {state === 'connecting' ? 'Cancel' : 'Close terminal'}
        </Button>
      </DialogFooter>
    </Dialog>
  );
};

import { LogViewer } from '@backstage/core-components';
import { Progress, useApi } from '@backstage/frontend-plugin-api';
import {
  Alert,
  Button,
  Dialog,
  DialogBody,
  DialogFooter,
  DialogHeader,
  Flex,
  Switch,
  Text,
} from '@backstage/ui';
import { useEffect, useRef, useState } from 'react';
import { workloadsApiRef } from '../api';

/** More would make the browser slow. The oldest lines are dropped. */
export const MAX_LENGTH = 5_000_000;
/** Dropping much at once means that it does not happen for every line. */
const KEPT_LENGTH = 4_000_000;
/** Lines are shown together, because a busy pod writes many each second. */
const SHOW_INTERVAL_MS = 250;

function append(text: string, added: string): string {
  const all = text + added;
  if (all.length <= MAX_LENGTH) return all;
  const kept = all.slice(-KEPT_LENGTH);
  return kept.slice(kept.indexOf('\n') + 1);
}

function download(text: string, name: string) {
  const link = document.createElement('a');
  link.href = URL.createObjectURL(new Blob([text], { type: 'text/plain' }));
  link.download = name;
  link.click();
  URL.revokeObjectURL(link.href);
}

export type LogsTarget = {
  entityRef: string;
  cluster: string;
  pod: string;
  container: string;
  /** False if the container has not restarted. */
  hasPrevious: boolean;
};

type State = 'loading' | 'open' | 'paused' | 'ended' | Error;

export const LogsDialog = (props: {
  target: LogsTarget;
  onClose: () => void;
}) => {
  const { target, onClose } = props;
  const { entityRef, cluster, pod, container, hasPrevious } = target;
  const api = useApi(workloadsApiRef);
  const [follow, setFollow] = useState(true);
  const [previous, setPrevious] = useState(false);
  const [round, setRound] = useState(0);
  const [text, setText] = useState('');
  const [state, setState] = useState<State>('loading');
  const loaded = useRef<string>();

  useEffect(() => {
    const key = `${previous} ${round}`;
    // Keeps what is there, so that it can be read without moving.
    if (!follow && loaded.current === key) {
      setState(last => (last === 'open' ? 'paused' : last));
      return undefined;
    }
    loaded.current = key;
    const controller = new AbortController();
    let waiting = '';
    let timer: ReturnType<typeof setTimeout> | undefined;
    const show = () => {
      timer = undefined;
      const added = waiting;
      waiting = '';
      if (added) setText(last => append(last, added));
    };
    const stop = (result: State) => {
      if (controller.signal.aborted) return;
      clearTimeout(timer);
      show();
      setState(result);
    };
    setText('');
    setState('loading');
    api
      .readLogs(
        entityRef,
        { cluster, pod, container, previous, follow: follow && !previous },
        {
          signal: controller.signal,
          onOpen: () => {
            if (!controller.signal.aborted) setState('open');
          },
          onText: added => {
            if (controller.signal.aborted) return;
            waiting += added;
            timer ??= setTimeout(show, SHOW_INTERVAL_MS);
          },
        },
      )
      .then(
        () => stop('ended'),
        (error: Error) => stop(error),
      );
    return () => {
      controller.abort();
      clearTimeout(timer);
      // Not lost when following is switched off
      show();
    };
  }, [api, entityRef, cluster, pod, container, follow, previous, round]);

  const isFollowing = follow && !previous;
  return (
    <Dialog
      isOpen
      width="min(1100px, 95vw)"
      height="min(700px, 90vh)"
      onOpenChange={isOpen => !isOpen && onClose()}
    >
      <DialogHeader>{`Logs of ${pod} / ${container}`}</DialogHeader>
      <DialogBody>
        <Flex direction="column" gap="3" style={{ height: '100%' }}>
          <Flex gap="4" align="center">
            <Switch
              label="Follow"
              isSelected={isFollowing}
              isDisabled={previous}
              onChange={setFollow}
            />
            <Switch
              label="Before the last restart"
              isSelected={previous}
              isDisabled={!hasPrevious}
              onChange={setPrevious}
            />
          </Flex>
          {state instanceof Error && (
            <Alert
              status="danger"
              icon
              title={
                text ? 'The connection was lost' : 'The logs are not available'
              }
              description={state.message}
            />
          )}
          {state === 'ended' && isFollowing && (
            <Alert
              status="info"
              icon
              title="No more lines"
              description="The container has stopped, or the maximum time to follow a log is over."
            />
          )}
          {state === 'loading' && <Progress />}
          {!text && ['open', 'paused', 'ended'].includes(state as string) && (
            <Text>Nothing has been logged.</Text>
          )}
          {text && (
            <div style={{ flex: 1, minHeight: 0 }}>
              <LogViewer
                text={text}
                onDownloadLog={() => download(text, `${pod}-${container}.log`)}
              />
            </div>
          )}
        </Flex>
      </DialogBody>
      <DialogFooter>
        {(state === 'ended' || state instanceof Error) && (
          <Button variant="secondary" onPress={() => setRound(round + 1)}>
            Load again
          </Button>
        )}
        <Button variant="secondary" onPress={onClose}>
          Close logs
        </Button>
      </DialogFooter>
    </Dialog>
  );
};

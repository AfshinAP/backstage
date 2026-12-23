import { useApi } from '@backstage/frontend-plugin-api';
import type {
  CliAccess,
  ComponentWorkloads,
} from '@internal/backstage-plugin-kubernetes-workloads-common';
import { useCallback, useEffect, useState } from 'react';
import { workloadsApiRef } from '../api';

export const INTERVAL_MS = 10_000;
export const ROLLOUT_INTERVAL_MS = 2_000;

type State = {
  components?: ComponentWorkloads[];
  cli?: CliAccess[];
  error?: Error;
};

/**
 * Loads the workloads again and again, faster while pods are being replaced.
 * After a failed request, the last known workloads are kept.
 */
export function useWorkloads(entityRef: string) {
  const api = useApi(workloadsApiRef);
  const [state, setState] = useState<State>({});
  const [round, setRound] = useState(0);
  const refresh = useCallback(() => setRound(current => current + 1), []);

  useEffect(() => setState({}), [api, entityRef]);
  useEffect(() => {
    let isStopped = false;
    let timer: ReturnType<typeof setTimeout>;
    const load = async () => {
      let delay = INTERVAL_MS;
      // Nobody is looking, so the cluster does not have to be asked.
      if (!document.hidden) {
        try {
          const { components, cli } = await api.list(entityRef);
          if (isStopped) return;
          setState({ components, cli });
          const isRollingOut = components.some(component =>
            component.workloads.some(w => w.rollout === 'progressing'),
          );
          if (isRollingOut) delay = ROLLOUT_INTERVAL_MS;
        } catch (error) {
          if (isStopped) return;
          setState(last => ({ ...last, error: error as Error }));
        }
      }
      timer = setTimeout(load, delay);
    };
    const onVisible = () => {
      if (!document.hidden) refresh();
    };
    load();
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      isStopped = true;
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [api, entityRef, refresh, round]);

  return { ...state, refresh };
}

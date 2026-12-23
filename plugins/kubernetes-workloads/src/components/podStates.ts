import type {
  PodInfo,
  PodState,
} from '@internal/backstage-plugin-kubernetes-workloads-common';

/** The symbols tell the states apart without colours. */
export const POD_STATES: Record<
  PodState,
  { label: string; symbol: string; color: string }
> = {
  running: { label: 'Running', symbol: '✓', color: 'var(--bui-fg-positive)' },
  starting: {
    label: 'Starting',
    symbol: '…',
    color: 'var(--bui-fg-announcement)',
  },
  failing: { label: 'Failing', symbol: '!', color: 'var(--bui-fg-negative)' },
  terminating: {
    label: 'Terminating',
    symbol: '×',
    color: 'var(--bui-fg-warning)',
  },
  completed: {
    label: 'Completed',
    symbol: '■',
    color: 'var(--bui-fg-secondary)',
  },
};

export function describePod({ state, reason, isOutdated }: PodInfo): string {
  const label = POD_STATES[state].label;
  return [reason ? `${label} (${reason})` : label]
    .concat(isOutdated ? 'old version' : [])
    .join(', ');
}

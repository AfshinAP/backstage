import { Flex, Text } from '@backstage/ui';
import type {
  PodInfo,
  PodState,
} from '@internal/backstage-plugin-kubernetes-workloads-common';
import { makeStyles } from '@material-ui/core/styles';
import { describePod, POD_STATES } from './podStates';

const useStyles = makeStyles({
  pod: {
    width: 44,
    height: 48,
    padding: 0,
    border: 0,
    background: 'none',
    cursor: 'pointer',
    borderRadius: 4,
    '&:hover svg': { transform: 'scale(1.1)' },
    '&:focus-visible': { outline: '2px solid currentColor' },
    '& svg': { display: 'block', transition: 'transform 100ms' },
  },
  changing: {
    '@media (prefers-reduced-motion: no-preference)': {
      animation: '$pulse 1.2s ease-in-out infinite alternate',
    },
  },
  '@keyframes pulse': { from: { opacity: 1 }, to: { opacity: 0.45 } },
});

/** Filled, or only an outline for pods of the old version. */
const Hexagon = (props: {
  state: PodState;
  isOutdated: boolean;
  size: number;
}) => {
  const { color, symbol } = POD_STATES[props.state];
  return (
    <svg
      viewBox="0 0 44 48"
      width={props.size}
      height={(props.size * 48) / 44}
      aria-hidden
    >
      <polygon
        points="22,3 40,13.5 40,34.5 22,45 4,34.5 4,13.5"
        fill={props.isOutdated ? 'none' : color}
        stroke={color}
        strokeWidth="3"
        strokeLinejoin="round"
        strokeDasharray={props.isOutdated ? '5 3' : undefined}
      />
      <text
        x="22"
        y="24"
        textAnchor="middle"
        dominantBaseline="central"
        fontSize="18"
        fontWeight="bold"
        fill={props.isOutdated ? color : 'var(--bui-bg-app)'}
      >
        {symbol}
      </text>
    </svg>
  );
};

/** One hexagon for each pod, and the number of pods in each state. */
export const PodGrid = (props: {
  pods: PodInfo[];
  onOpen: (pod: PodInfo) => void;
}) => {
  const { pods, onOpen } = props;
  const classes = useStyles();
  if (!pods.length) return <Text color="secondary">No pods</Text>;

  const states = (Object.keys(POD_STATES) as PodState[])
    .map(state => ({
      state,
      count: pods.filter(p => p.state === state).length,
    }))
    .filter(({ count }) => count > 0);
  return (
    <Flex direction="column" gap="2">
      <Flex gap="1" style={{ flexWrap: 'wrap' }}>
        {pods.map(pod => {
          const label = `${pod.name}: ${describePod(pod)}`;
          const isChanging =
            pod.state === 'starting' || pod.state === 'terminating';
          return (
            <button
              key={`${pod.cluster}/${pod.name}`}
              type="button"
              className={`${classes.pod} ${isChanging ? classes.changing : ''}`}
              aria-label={label}
              title={label}
              onClick={() => onOpen(pod)}
            >
              <Hexagon
                state={pod.state}
                isOutdated={pod.isOutdated}
                size={44}
              />
            </button>
          );
        })}
      </Flex>
      <Flex gap="4" style={{ flexWrap: 'wrap' }}>
        {states.map(({ state, count }) => (
          <Flex key={state} align="center" gap="1">
            <Hexagon state={state} isOutdated={false} size={16} />
            <Text variant="body-small" color="secondary">
              {`${count} ${POD_STATES[state].label.toLocaleLowerCase('en-US')}`}
            </Text>
          </Flex>
        ))}
        {pods.some(pod => pod.isOutdated) && (
          <Text variant="body-small" color="secondary">
            Outlined: old version
          </Text>
        )}
      </Flex>
    </Flex>
  );
};

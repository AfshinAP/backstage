import {
  Badge,
  Button,
  Cell,
  CellText,
  type ColumnConfig,
  Flex,
  Table,
  Text,
} from '@backstage/ui';
import type {
  SecretDetails,
  SecretVersion,
  VaultInfo,
} from '@internal/backstage-plugin-vault-kv-common';

export type HistoryAction =
  | 'view'
  | 'compare'
  | 'restore'
  | 'delete'
  | 'undelete'
  | 'destroy';

const LABELS: Record<HistoryAction, string> = {
  view: 'View',
  compare: 'Compare',
  restore: 'Restore',
  delete: 'Delete',
  undelete: 'Undelete',
  destroy: 'Destroy',
};

/** What the user can do with a version, in the order of the buttons. */
function actionsFor(
  { version, state }: SecretVersion,
  { currentVersion, versions }: SecretDetails,
  can: VaultInfo['can'],
): HistoryAction[] {
  const isAvailable = state === 'available';
  const isComparable =
    isAvailable && versions.filter(v => v.state === 'available').length > 1;
  const actions: [HistoryAction, boolean][] = [
    ['view', isAvailable],
    ['compare', isComparable && can.reveal],
    ['restore', isAvailable && version !== currentVersion && can.update],
    ['delete', isAvailable && can.delete],
    ['undelete', state === 'deleted' && can.delete],
    ['destroy', state !== 'destroyed' && can.destroy],
  ];
  return actions.filter(([, isPossible]) => isPossible).map(([name]) => name);
}

export const VersionHistory = (props: {
  secret: SecretDetails;
  can: VaultInfo['can'];
  onAction: (action: HistoryAction, version: number) => void;
}) => {
  const { secret, can, onAction } = props;
  const columns: ColumnConfig<SecretVersion & { id: number }>[] = [
    {
      id: 'version',
      label: 'Version',
      isRowHeader: true,
      cell: ({ version }) => (
        <CellText
          title={`Version ${version}`}
          description={
            version === secret.currentVersion ? 'Latest version' : undefined
          }
        />
      ),
    },
    {
      id: 'created',
      label: 'Created',
      cell: ({ createdTime }) => (
        <CellText title={new Date(createdTime).toLocaleString()} />
      ),
    },
    {
      id: 'state',
      label: 'State',
      width: 120,
      cell: ({ state }) => (
        <Cell>
          <Badge>{state}</Badge>
        </Cell>
      ),
    },
    {
      id: 'actions',
      label: 'Actions',
      width: 440,
      cell: entry => (
        <Cell>
          <Flex gap="1" style={{ flexWrap: 'wrap' }}>
            {actionsFor(entry, secret, can).map(action => (
              <Button
                key={action}
                variant="tertiary"
                size="small"
                aria-label={`${LABELS[action]} version ${entry.version}`}
                onPress={() => onAction(action, entry.version)}
              >
                {LABELS[action]}
              </Button>
            ))}
          </Flex>
        </Cell>
      ),
    },
  ];
  return (
    <Table
      columnConfig={columns}
      data={secret.versions.map(entry => ({ ...entry, id: entry.version }))}
      pagination={{ type: 'none' }}
      emptyState={<Text>No versions yet</Text>}
    />
  );
};

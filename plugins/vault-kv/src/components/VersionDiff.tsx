import { Progress, useApi } from '@backstage/frontend-plugin-api';
import {
  Alert,
  Badge,
  Button,
  Cell,
  CellText,
  type ColumnConfig,
  Flex,
  Select,
  Switch,
  Table,
  Text,
} from '@backstage/ui';
import type {
  SecretData,
  SecretDetails,
  VaultInfo,
} from '@internal/backstage-plugin-vault-kv-common';
import { useState } from 'react';
import useAsync from 'react-use/esm/useAsync';
import { vaultKvApiRef } from '../api';
import { formatValue, MASK } from './secretData';

export type Change = {
  /** The name of the key. */
  id: string;
  kind: 'added' | 'removed' | 'changed';
  before?: string;
  after?: string;
};

/** The keys that differ between two versions. */
export function diffData(before: SecretData, after: SecretData): Change[] {
  const names = new Set([...Object.keys(before), ...Object.keys(after)]);
  return [...names].sort().flatMap((id): Change[] => {
    const isBefore = Object.hasOwn(before, id);
    const isAfter = Object.hasOwn(after, id);
    if (!isBefore) {
      return [{ id, kind: 'added', after: formatValue(after[id]) }];
    }
    if (!isAfter) {
      return [{ id, kind: 'removed', before: formatValue(before[id]) }];
    }
    // Compared as JSON, so that the text "1" and the number 1 differ.
    return JSON.stringify(before[id]) === JSON.stringify(after[id])
      ? []
      : [
          {
            id,
            kind: 'changed',
            before: formatValue(before[id]),
            after: formatValue(after[id]),
          },
        ];
  });
}

export const VersionDiff = (props: {
  info: VaultInfo;
  secret: SecretDetails;
  /** The version to start with. */
  version: number;
  onClose: () => void;
}) => {
  const { info, secret, version, onClose } = props;
  const { path } = secret;
  const { entityRef } = info;
  const api = useApi(vaultKvApiRef);
  const available = secret.versions
    .filter(entry => entry.state === 'available')
    .map(entry => entry.version);
  // The latest version is compared with the one before, all others with the
  // latest.
  const other = available.find(entry => entry !== version) ?? version;
  const [from, setFrom] = useState(Math.min(version, other));
  const [to, setTo] = useState(Math.max(version, other));
  const [isShown, setIsShown] = useState(false);

  const changes = useAsync(async () => {
    const [before, after] = await Promise.all([
      api.reveal(entityRef, path, from),
      api.reveal(entityRef, path, to),
    ]);
    return diffData(before.data, after.data);
  }, [api, entityRef, path, from, to]);

  const valueCell = (value?: string) => (
    <Cell>
      <Text style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
        {value !== undefined && !isShown ? MASK : value ?? '–'}
      </Text>
    </Cell>
  );
  const columns: ColumnConfig<Change>[] = [
    {
      id: 'key',
      label: 'Key',
      isRowHeader: true,
      cell: ({ id }) => <CellText title={id} />,
    },
    {
      id: 'kind',
      label: 'Change',
      width: 120,
      cell: ({ kind }) => (
        <Cell>
          <Badge>{kind}</Badge>
        </Cell>
      ),
    },
    {
      id: 'before',
      label: `Version ${from}`,
      cell: ({ before }) => valueCell(before),
    },
    {
      id: 'after',
      label: `Version ${to}`,
      cell: ({ after }) => valueCell(after),
    },
  ];
  const options = available.map(entry => ({
    value: String(entry),
    label: `Version ${entry}`,
  }));

  return (
    <>
      <Text variant="title-small" as="h2">
        {`Compare versions of ${info.path}${path}`}
      </Text>
      <Flex align="end" gap="4" style={{ flexWrap: 'wrap' }}>
        <Select
          label="From"
          options={options}
          value={String(from)}
          onChange={key => setFrom(Number(key))}
        />
        <Select
          label="To"
          options={options}
          value={String(to)}
          onChange={key => setTo(Number(key))}
        />
        <Switch
          label="Show values"
          isSelected={isShown}
          onChange={setIsShown}
        />
      </Flex>
      {changes.error && (
        <Alert
          status="danger"
          icon
          title="The versions could not be compared"
          description={changes.error.message}
        />
      )}
      {changes.loading && <Progress />}
      {!changes.loading && changes.value && (
        <Table
          columnConfig={columns}
          data={changes.value}
          pagination={{ type: 'none' }}
          emptyState={<Text>Both versions are the same</Text>}
        />
      )}
      <Flex>
        <Button variant="secondary" onPress={onClose}>
          Back
        </Button>
      </Flex>
    </>
  );
};

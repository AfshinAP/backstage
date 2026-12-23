import { useApi } from '@backstage/frontend-plugin-api';
import {
  Badge,
  Button,
  CellText,
  type ColumnConfig,
  Flex,
  SearchField,
  Table,
  Text,
} from '@backstage/ui';
import {
  isFolder,
  type VaultInfo,
} from '@internal/backstage-plugin-vault-kv-common';
import { useState } from 'react';
import useAsync from 'react-use/esm/useAsync';
import { vaultKvApiRef } from '../api';
import { ancestors, baseName } from './paths';

/** The id is the path of the folder or secret. */
type Row = { id: string };

const columns: ColumnConfig<Row>[] = [
  {
    id: 'name',
    label: 'Name',
    isRowHeader: true,
    cell: ({ id }) => (
      <CellText title={baseName(id)} leadingIcon={isFolder(id) ? '📁' : '🔒'} />
    ),
  },
];

export const SecretList = (props: {
  info: VaultInfo;
  folder: string;
  onOpenFolder: (folder: string) => void;
  onOpenSecret: (path: string) => void;
  onCreate: () => void;
}) => {
  const { folder, onOpenFolder, onOpenSecret } = props;
  const { entityRef, engine, path: root, can } = props.info;
  const api = useApi(vaultKvApiRef);
  const [filter, setFilter] = useState('');
  const list = useAsync(
    () => api.list(entityRef, folder),
    [api, entityRef, folder],
  );

  const rows =
    list.value &&
    [...list.value.folders, ...list.value.secrets]
      .filter(path =>
        baseName(path)
          .toLocaleLowerCase('en-US')
          .includes(filter.trim().toLocaleLowerCase('en-US')),
      )
      .map(id => ({ id }));

  return (
    <>
      <Flex align="center" gap="1" style={{ flexWrap: 'wrap' }}>
        <Badge>{engine}</Badge>
        {['', ...ancestors(folder)].map(path => (
          <Button
            key={path}
            variant="tertiary"
            isDisabled={path === folder}
            onPress={() => onOpenFolder(path)}
          >
            {path === '' ? root : baseName(path)}
          </Button>
        ))}
        {!can.create && !can.update && !can.delete && !can.destroy && (
          <Badge>Read-only</Badge>
        )}
      </Flex>
      <Flex justify="between" align="center" gap="4">
        <SearchField
          aria-label="Filter this folder"
          placeholder="Filter this folder"
          value={filter}
          onChange={setFilter}
        />
        {can.create && <Button onPress={props.onCreate}>Create secret</Button>}
      </Flex>
      <Table
        columnConfig={columns}
        data={rows}
        isPending={list.loading}
        error={list.error}
        pagination={{ type: 'none' }}
        rowConfig={{
          onClick: ({ id }) =>
            isFolder(id) ? onOpenFolder(id) : onOpenSecret(id),
        }}
        emptyState={
          <Text>
            {filter ? 'Nothing matches the filter' : 'No secrets yet'}
          </Text>
        }
      />
    </>
  );
};

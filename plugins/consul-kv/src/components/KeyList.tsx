import { toastApiRef, useApi } from '@backstage/frontend-plugin-api';
import {
  Alert,
  Badge,
  Button,
  Cell,
  CellText,
  type ColumnConfig,
  Flex,
  SearchField,
  Table,
  Text,
} from '@backstage/ui';
import {
  isFolder,
  type KvInfo,
} from '@internal/backstage-plugin-consul-kv-common';
import { useState } from 'react';
import useAsyncRetry from 'react-use/esm/useAsyncRetry';
import { consulKvApiRef } from '../api';
import { ConfirmDialog } from './ConfirmDialog';
import { ancestors, baseName } from './paths';

/** The id is the path of the folder or key. */
type Row = { id: string };

export const KeyList = (props: {
  info: KvInfo;
  folder: string;
  onOpenFolder: (folder: string) => void;
  onOpenKey: (key: string) => void;
  onCreate: () => void;
}) => {
  const { folder, onOpenFolder, onOpenKey } = props;
  const { entityRef, prefix, can } = props.info;
  const api = useApi(consulKvApiRef);
  const toastApi = useApi(toastApiRef);
  const [filter, setFilter] = useState('');
  const [toDelete, setToDelete] = useState<string>();
  const list = useAsyncRetry(
    () => api.list(entityRef, folder),
    [api, entityRef, folder],
  );

  const remove = async (path: string) => {
    if (isFolder(path)) {
      await api.deleteFolder(entityRef, path);
    } else {
      const { modifyIndex } = await api.getValue(entityRef, path);
      await api.deleteKey(entityRef, path, modifyIndex);
    }
    setToDelete(undefined);
    toastApi.post({ title: `Deleted ${baseName(path)}`, timeout: 5000 });
    list.retry();
  };

  const columns: ColumnConfig<Row>[] = [
    {
      id: 'name',
      label: 'Name',
      isRowHeader: true,
      cell: ({ id }) => (
        <CellText
          title={baseName(id)}
          leadingIcon={isFolder(id) ? '📁' : '🔑'}
        />
      ),
    },
  ];
  if (can.delete) {
    columns.push({
      id: 'actions',
      label: 'Actions',
      width: 120,
      cell: ({ id }) => (
        <Cell>
          <Button
            variant="tertiary"
            aria-label={`Delete ${baseName(id)}`}
            onPress={() => setToDelete(id)}
          >
            Delete
          </Button>
        </Cell>
      ),
    });
  }

  const rows =
    list.value &&
    [...list.value.folders, ...list.value.keys]
      .filter(path =>
        baseName(path)
          .toLocaleLowerCase('en-US')
          .includes(filter.trim().toLocaleLowerCase('en-US')),
      )
      .map(id => ({ id }));

  return (
    <>
      <Flex align="center" gap="1" style={{ flexWrap: 'wrap' }}>
        {['', ...ancestors(folder)].map(path => (
          <Button
            key={path}
            variant="tertiary"
            isDisabled={path === folder}
            onPress={() => onOpenFolder(path)}
          >
            {path === '' ? prefix : baseName(path)}
          </Button>
        ))}
        {!can.create && !can.update && !can.delete && <Badge>Read-only</Badge>}
      </Flex>
      <Flex justify="between" align="center" gap="4">
        <SearchField
          aria-label="Filter this folder"
          placeholder="Filter this folder"
          value={filter}
          onChange={setFilter}
        />
        {can.create && <Button onPress={props.onCreate}>Create</Button>}
      </Flex>
      {list.value?.incomplete && (
        <Alert
          status="warning"
          icon
          title="Some keys are not shown"
          description="The Consul token that Backstage uses has no access to them."
        />
      )}
      <Table
        columnConfig={columns}
        data={rows}
        isPending={list.loading}
        error={list.error}
        pagination={{ type: 'none' }}
        rowConfig={{
          onClick: ({ id }) =>
            isFolder(id) ? onOpenFolder(id) : onOpenKey(id),
        }}
        emptyState={
          <Text>{filter ? 'Nothing matches the filter' : 'No keys yet'}</Text>
        }
      />
      {toDelete && (
        <ConfirmDialog
          title={
            isFolder(toDelete) ? 'Delete this folder?' : 'Delete this key?'
          }
          description={
            isFolder(toDelete)
              ? `${prefix}${toDelete} and all keys and folders in it will be deleted. This cannot be undone.`
              : `${prefix}${toDelete} will be deleted. This cannot be undone.`
          }
          confirmLabel="Delete"
          onConfirm={() => remove(toDelete)}
          onCancel={() => setToDelete(undefined)}
        />
      )}
    </>
  );
};

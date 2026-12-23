import { useApi } from '@backstage/frontend-plugin-api';
import {
  Button,
  CellText,
  type ColumnConfig,
  Flex,
  Select,
  Table,
  Text,
} from '@backstage/ui';
import type {
  MergeRequestState,
  MergeRequestSummary,
  RepositoryInfo,
} from '@internal/backstage-plugin-gitlab-repo-common';
import { useState } from 'react';
import useAsync from 'react-use/esm/useAsync';
import { gitlabRepoApiRef } from '../api';

type Row = MergeRequestSummary & { id: number };

const columns: ColumnConfig<Row>[] = [
  {
    id: 'title',
    label: 'Merge request',
    isRowHeader: true,
    cell: mr => (
      <CellText
        title={mr.draft ? `${mr.title} (draft)` : mr.title}
        description={`!${mr.iid}`}
      />
    ),
  },
  {
    id: 'branches',
    label: 'Branches',
    cell: mr => <CellText title={`${mr.sourceBranch} → ${mr.targetBranch}`} />,
  },
  {
    id: 'updated',
    label: 'Updated',
    cell: mr => <CellText title={new Date(mr.updatedAt).toLocaleString()} />,
  },
];

export const MergeRequestList = (props: {
  repository: RepositoryInfo;
  onCreate: () => void;
  onOpen: (iid: number) => void;
}) => {
  const { systemRef, can } = props.repository;
  const api = useApi(gitlabRepoApiRef);
  const [state, setState] = useState<MergeRequestState>('opened');
  const [page, setPage] = useState(1);
  const list = useAsync(
    () => api.listMergeRequests(systemRef, { state, page }),
    [api, systemRef, state, page],
  );

  return (
    <Flex direction="column" gap="4">
      <Flex justify="between" align="end">
        <Select
          label="Status"
          options={[
            { value: 'opened', label: 'Open' },
            { value: 'merged', label: 'Merged' },
            { value: 'closed', label: 'Closed' },
          ]}
          value={state}
          onChange={value => {
            setState(value as MergeRequestState);
            setPage(1);
          }}
        />
        {can.update && (
          <Button onPress={props.onCreate}>New merge request</Button>
        )}
      </Flex>
      <Table
        columnConfig={columns}
        data={list.value?.items.map(mr => ({ ...mr, id: mr.iid }))}
        isPending={list.loading}
        error={list.error}
        pagination={{ type: 'none' }}
        rowConfig={{ onClick: mr => props.onOpen(mr.iid) }}
        emptyState={<Text>No merge requests</Text>}
      />
      {(page > 1 || list.value?.hasNextPage) && (
        <Flex justify="end" gap="2">
          <Button
            variant="secondary"
            isDisabled={page === 1 || list.loading}
            onPress={() => setPage(page - 1)}
          >
            Previous
          </Button>
          <Button
            variant="secondary"
            isDisabled={!list.value?.hasNextPage || list.loading}
            onPress={() => setPage(page + 1)}
          >
            Next
          </Button>
        </Flex>
      )}
    </Flex>
  );
};

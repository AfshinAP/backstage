import { useApi, useRouteRef } from '@backstage/frontend-plugin-api';
import { EntityDisplayName } from '@backstage/plugin-catalog-react';
import {
  Badge,
  Cell,
  CellText,
  type ColumnConfig,
  Container,
  Select,
  Table,
  Text,
} from '@backstage/ui';
import type { ApprovalRequest } from '@internal/backstage-plugin-scaffolder-approvals-common';
import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import useAsync from 'react-use/esm/useAsync';
import { approvalsApiRef, type ApprovalView } from '../api';
import { requestRouteRef } from '../routes';
import { STATUS_LABELS } from './status';

const columns: ColumnConfig<ApprovalRequest>[] = [
  {
    id: 'title',
    label: 'Request',
    isRowHeader: true,
    cell: request => <CellText title={request.title} />,
  },
  {
    id: 'requestedBy',
    label: 'Requested by',
    cell: request => (
      <Cell>
        <EntityDisplayName entityRef={request.requestedBy} hideIcon />
      </Cell>
    ),
  },
  {
    id: 'missing',
    label: 'Missing approvals',
    cell: request => (
      <CellText
        title={
          request.requirements
            .filter(r => r.approvedBy.length < r.minApprovals)
            .map(r => r.name)
            .join(', ') || '–'
        }
      />
    ),
  },
  {
    id: 'status',
    label: 'Status',
    width: 140,
    cell: request => (
      <Cell>
        <Badge>{STATUS_LABELS[request.status]}</Badge>
      </Cell>
    ),
  },
  {
    id: 'created',
    label: 'Requested',
    cell: request => (
      <CellText title={new Date(request.createdAt).toLocaleString()} />
    ),
  },
];

export const RequestList = () => {
  const api = useApi(approvalsApiRef);
  const navigate = useNavigate();
  const requestRoute = useRouteRef(requestRouteRef);
  const [view, setView] = useState<ApprovalView>('waiting');
  const list = useAsync(() => api.list(view), [api, view]);

  return (
    <Container py="4">
      <Select
        label="Show"
        options={[
          { value: 'waiting', label: 'Waiting for me' },
          { value: 'mine', label: 'My requests' },
          { value: 'all', label: 'All that I can see' },
        ]}
        value={view}
        onChange={key => key && setView(key as ApprovalView)}
        style={{ maxWidth: 240, marginBottom: 'var(--bui-space-4)' }}
      />
      <Table
        columnConfig={columns}
        data={list.value}
        isPending={list.loading}
        error={list.error}
        pagination={{ type: 'none' }}
        rowConfig={{
          onClick: ({ id }) => {
            const path = requestRoute?.({ id });
            if (path) navigate(path);
          },
        }}
        emptyState={
          <Text>
            {view === 'waiting'
              ? 'Nothing is waiting for your approval'
              : 'No requests'}
          </Text>
        }
      />
    </Container>
  );
};

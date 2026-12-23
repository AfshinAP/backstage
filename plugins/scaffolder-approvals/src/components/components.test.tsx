import { renderInTestApp } from '@backstage/frontend-test-utils';
import { entityRouteRef } from '@backstage/plugin-catalog-react';
import type { ApprovalRequestDetails } from '@internal/backstage-plugin-scaffolder-approvals-common';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Route, Routes } from 'react-router-dom';
import scaffolderApprovalsPlugin from '..';
import { type ApprovalsApi, approvalsApiRef } from '../api';
import { rootRouteRef } from '../routes';
import { ApprovalsPage } from './ApprovalsPage';
import { TaskApprovals } from './TaskApprovals';

const request: ApprovalRequestDetails = {
  id: 'r1',
  taskId: 't1',
  title: 'Change payments',
  requestedBy: 'user:default/alice',
  status: 'pending',
  createdAt: '2026-01-01T00:00:00Z',
  expiresAt: '2026-01-01T08:00:00Z',
  requirements: [
    {
      name: 'Product owner (Payments)',
      approvers: ['group:default/product'],
      minApprovals: 1,
      approvedBy: ['user:default/carol'],
    },
    {
      name: 'Platform',
      approvers: ['group:default/platform'],
      minApprovals: 1,
      approvedBy: [],
    },
  ],
  decisions: [
    {
      user: 'user:default/carol',
      decision: 'approve',
      comment: 'looks good',
      createdAt: '2026-01-01T01:00:00Z',
    },
  ],
  canDecide: true,
  diffs: [{ source: 'Consul', name: 'apps/a', kind: 'changed', patch: '' }],
};

const api: jest.Mocked<ApprovalsApi> = {
  list: jest.fn(),
  listForTask: jest.fn(),
  get: jest.fn(),
  decide: jest.fn(),
};
beforeEach(() => {
  jest.resetAllMocks();
  api.get.mockResolvedValue(request);
  api.list.mockResolvedValue([request]);
  api.listForTask.mockResolvedValue([request]);
});

const render = (path: string) =>
  renderInTestApp(
    <Routes>
      <Route path="/approvals/*" element={<ApprovalsPage />} />
      <Route
        path="/tasks/:taskId"
        element={
          <TaskApprovals
            output={{ text: [{ title: 'Result', content: 'done' }] }}
          />
        }
      />
    </Routes>,
    {
      apis: [[approvalsApiRef, api]],
      initialRouteEntries: [path],
      mountedRoutes: {
        '/approvals': rootRouteRef,
        '/catalog/:namespace/:kind/:name': entityRouteRef,
      },
    },
  );
const button = (name: string) => screen.findByRole('button', { name });

it('provides the page and the panel for tasks', () => {
  for (const id of [
    'page:scaffolder-approvals',
    'scaffolder-template-outputs:scaffolder-approvals/task-approvals',
  ]) {
    expect(scaffolderApprovalsPlugin.getExtension(id as any)).toBeDefined();
  }
});

it('lists what waits for the user, and opens it', async () => {
  render('/approvals');
  await userEvent.click(await screen.findByText('Change payments'));
  expect(api.list).toHaveBeenCalledWith('waiting');
  expect(await screen.findByText(/Can be approved until/)).toBeInTheDocument();
  expect(api.get).toHaveBeenCalledWith('r1');
});

it('shows progress and changes, and approves', async () => {
  render('/approvals/r1');
  expect(await screen.findByText('Approved')).toBeInTheDocument();
  expect(screen.getByText('0 of 1')).toBeInTheDocument();
  expect(screen.getByText(/looks good/)).toBeInTheDocument();
  expect(screen.getByRole('region', { name: 'apps/a' })).toBeInTheDocument();

  api.decide.mockResolvedValue(request);
  api.get.mockResolvedValue({
    ...request,
    status: 'approved',
    canDecide: false,
  });
  await userEvent.click(await button('Approve'));
  expect(api.decide).toHaveBeenCalledWith('r1', 'approve', '');
  await waitFor(() =>
    expect(screen.queryByRole('button', { name: 'Approve' })).toBeNull(),
  );
});

it('only rejects with a comment', async () => {
  render('/approvals/r1');
  expect(await button('Reject')).toBeDisabled();
  await userEvent.type(screen.getByLabelText(/Comment/), 'too risky');
  await userEvent.click(await button('Reject'));
  expect(api.decide).toHaveBeenCalledWith('r1', 'reject', 'too risky');
});

it('hides the form from those who cannot decide', async () => {
  api.get.mockResolvedValue({ ...request, canDecide: false });
  render('/approvals/r1');
  expect(await screen.findByText('Platform')).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Approve' })).toBeNull();
});

it('tells why a request cannot be shown', async () => {
  api.get.mockRejectedValue(new Error('No approval request'));
  render('/approvals/r1');
  expect(await screen.findByText('No approval request')).toBeInTheDocument();
});

it('shows approvals and the output on the page of a task', async () => {
  render('/tasks/t1');
  expect(
    await screen.findByRole('link', { name: 'Review and decide' }),
  ).toHaveAttribute('href', '/approvals/r1');
  expect(api.listForTask).toHaveBeenCalledWith('t1');
  expect(screen.getByText('done')).toBeInTheDocument();
});

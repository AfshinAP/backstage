import { renderInTestApp } from '@backstage/frontend-test-utils';
import { EntityProvider } from '@backstage/plugin-catalog-react';
import { start } from '@gitlab/web-ide';
import type {
  MergeRequestDetail,
  RepositoryInfo,
} from '@internal/backstage-plugin-gitlab-repo-common';
import { act, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { type GitlabRepoApi, gitlabRepoApiRef } from '../api';
import gitlabRepoPlugin from '..';
import { GitlabTab } from './GitlabTab';

jest.mock('@gitlab/web-ide', () => ({ start: jest.fn() }));

const systemRef = 'system:default/payments';
const entity = {
  apiVersion: 'backstage.io/v1alpha1',
  kind: 'System',
  metadata: {
    name: 'payments',
    annotations: { 'gitlab.com/project-slug': 'group/payments' },
  },
};
const repository: RepositoryInfo = {
  systemRef,
  projectPath: 'group/payments',
  webUrl: 'https://gitlab.example.com/group/payments',
  defaultBranch: 'main',
  can: { update: true, merge: true },
};
const mergeRequest: MergeRequestDetail = {
  iid: 7,
  title: 'Scale up',
  state: 'opened',
  draft: false,
  sourceBranch: 'feature',
  targetBranch: 'main',
  author: 'Bot',
  updatedAt: '2026-01-01T00:00:00Z',
  webUrl: 'https://gitlab.example.com/group/payments/-/merge_requests/7',
  description: '',
  sha: 'head',
  mergeStatus: 'mergeable',
  sameProject: true,
  changes: [
    { oldPath: 'a.yaml', newPath: 'a.yaml', kind: 'modified', diff: '-1\n+2' },
  ],
  changesTruncated: false,
};

const api: jest.Mocked<GitlabRepoApi> = {
  getRepository: jest.fn(),
  getIdeUrls: jest.fn(),
  openIdeSession: jest.fn(),
  closeIdeSession: jest.fn(),
  listBranches: jest.fn(),
  listMergeRequests: jest.fn(),
  getMergeRequest: jest.fn(),
  createMergeRequest: jest.fn(),
  mergeMergeRequest: jest.fn(),
};
const dispose = jest.fn();

beforeEach(() => {
  jest.resetAllMocks();
  jest.mocked(start).mockResolvedValue({ ready: Promise.resolve(), dispose });
  api.getRepository.mockResolvedValue(repository);
  api.getIdeUrls.mockResolvedValue({
    workbenchBaseUrl: 'http://backend/assets',
    gitlabUrl: 'http://backend/ide',
  });
  api.openIdeSession.mockResolvedValue({ token: 'session', expiresAt: '' });
  api.closeIdeSession.mockResolvedValue();
  api.listBranches.mockResolvedValue([
    { name: 'main', protected: true },
    { name: 'feature', protected: false },
  ]);
  api.listMergeRequests.mockResolvedValue({
    items: [mergeRequest],
    hasNextPage: false,
  });
  api.getMergeRequest.mockResolvedValue(mergeRequest);
});

const render = (query = '') =>
  renderInTestApp(
    <EntityProvider entity={entity}>
      <GitlabTab />
    </EntityProvider>,
    {
      apis: [[gitlabRepoApiRef, api]],
      initialRouteEntries: [`/${query}`],
    },
  );
const button = (name: string) => screen.findByRole('button', { name });

it('provides the entity tab', () => {
  expect(
    gitlabRepoPlugin.getExtension('entity-content:gitlab-repo' as any),
  ).toBeDefined();
});

describe('Code', () => {
  it('starts the IDE with a session and ends it when closed', async () => {
    const { unmount } = render();
    await waitFor(() => expect(start).toHaveBeenCalledTimes(1));
    expect(jest.mocked(start).mock.calls[0][1]).toMatchObject({
      gitlabUrl: 'http://backend/ide',
      projectPath: 'group/payments',
      auth: { type: 'token', token: 'session' },
      extensionMarketplaceSettings: { enabled: false },
    });
    await waitFor(async () =>
      expect(await button('Full screen')).toBeEnabled(),
    );
    unmount();
    expect(dispose).toHaveBeenCalled();
    expect(api.closeIdeSession).toHaveBeenCalledWith(systemRef, 'session');
  });

  it('keeps the IDE while the merge requests are shown', async () => {
    render();
    await waitFor(() => expect(start).toHaveBeenCalled());
    await userEvent.click(screen.getByRole('tab', { name: 'Merge requests' }));
    expect(await screen.findByText('Scale up')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('tab', { name: 'Code' }));
    expect(start).toHaveBeenCalledTimes(1);
    expect(dispose).not.toHaveBeenCalled();
  });

  it('renews the session, and warns when that fails', async () => {
    render();
    await waitFor(async () =>
      expect(await button('Full screen')).toBeEnabled(),
    );
    api.openIdeSession.mockRejectedValue(new Error('offline'));
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    expect(await screen.findByText(/commits may fail/)).toBeInTheDocument();
    expect(api.openIdeSession).toHaveBeenLastCalledWith(systemRef, 'session');
  });

  it('explains why the repository is not available', async () => {
    api.getRepository.mockRejectedValue(new Error('is not linked'));
    render();
    expect(await screen.findByText('is not linked')).toBeInTheDocument();
    expect(start).not.toHaveBeenCalled();
  });
});

describe('Merge requests', () => {
  it('creates one from the branches that the IDE passes on', async () => {
    api.createMergeRequest.mockResolvedValue({ iid: 7 });
    render('?view=new-merge-request&source=feature&target=main');
    await userEvent.type(await screen.findByLabelText(/Title/), 'Scale up');
    await userEvent.click(await button('Create merge request'));
    expect(await button('Merge')).toBeInTheDocument();
    expect(api.createMergeRequest).toHaveBeenCalledWith(systemRef, {
      sourceBranch: 'feature',
      targetBranch: 'main',
      title: 'Scale up',
      description: '',
      removeSourceBranch: true,
    });
    expect(start).not.toHaveBeenCalled();
  });

  it('merges the commit that is shown, after a confirmation', async () => {
    render('?view=merge-requests&mr=7');
    await userEvent.click(await button('Merge'));
    expect(api.mergeMergeRequest).not.toHaveBeenCalled();
    api.mergeMergeRequest.mockResolvedValue();
    api.getMergeRequest.mockResolvedValue({ ...mergeRequest, state: 'merged' });
    await userEvent.click(await button('Merge now'));
    expect(api.mergeMergeRequest).toHaveBeenCalledWith(systemRef, 7, 'head');
    expect(await screen.findByText('merged')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Merge' })).toBeNull();
  });

  it('shows why it cannot be merged', async () => {
    api.getMergeRequest.mockResolvedValue({
      ...mergeRequest,
      mergeStatus: 'not_approved',
    });
    render('?view=merge-requests&mr=7');
    expect(
      await screen.findByText('An approval is needed first.'),
    ).toBeInTheDocument();
    expect(await button('Merge')).toBeDisabled();
  });

  it('hides actions that the user is not allowed to use', async () => {
    api.getRepository.mockResolvedValue({
      ...repository,
      can: { update: false, merge: false },
    });
    const { unmount } = render('?view=merge-requests');
    expect(await screen.findByText('Scale up')).toBeInTheDocument();
    expect(screen.getByText('Read-only')).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'New merge request' }),
    ).toBeNull();
    unmount();
    render('?view=merge-requests&mr=7');
    expect(await screen.findByText('a.yaml')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Merge' })).toBeNull();
  });
});

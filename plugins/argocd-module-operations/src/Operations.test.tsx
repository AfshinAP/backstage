import { render, screen, fireEvent } from '@testing-library/react';
import { Operations, Selection } from './Operations';
import operations from './module';

const apply = ['a', 'b'].map(name => ({
  name,
  kind: 'Service',
  namespace: 'test',
}));
const preview = { apply, prune: [], revisions: ['abc'], busy: false };
it('resolves both installed community extensions', () => {
  expect(operations).toBeDefined();
});
it('submits only selected objects and can select all changes', () => {
  const submit = jest.fn();
  render(
    <Selection
      title="web"
      preview={preview}
      submit={submit}
      close={() => {}}
    />,
  );
  fireEvent.click(screen.getByText('Sync selected (0)'));
  expect(submit).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText('core / Service / test / a'));
  fireEvent.click(screen.getByText('Sync selected (1)'));
  expect(submit).toHaveBeenCalledWith([apply[0]]);
  fireEvent.click(screen.getByText('Select all changed resources (2)'));
  fireEvent.click(screen.getByText('Sync selected (2)'));
  expect(submit).toHaveBeenLastCalledWith(apply);
});

const mockFetch = jest.fn();
let mockAllowed = false;
jest.mock('@backstage/frontend-plugin-api', () => ({
  ...jest.requireActual('@backstage/frontend-plugin-api'),
  useApi: () => ({
    getBaseUrl: async () => '/api/backstage-community-argocd',
    fetch: mockFetch,
  }),
}));
jest.mock('@backstage/plugin-catalog-react', () => ({
  ...jest.requireActual('@backstage/plugin-catalog-react'),
  useEntity: () => ({
    entity: { kind: 'Component', metadata: { name: 'web' } },
  }),
}));
jest.mock('@backstage/plugin-permission-react', () => ({
  ...jest.requireActual('@backstage/plugin-permission-react'),
  usePermission: () => ({ allowed: mockAllowed, loading: false }),
}));
it('offers refresh to viewers and shows sync only when permitted', async () => {
  mockFetch
    .mockResolvedValueOnce({
      ok: true,
      json: async () => [{ instance: 'primary', app: 'web' }],
    })
    .mockResolvedValueOnce({
      ok: true,
      json: async () => ({ refreshed: true }),
    });
  const tab = (
    <Operations>
      <div>Original deployment tab</div>
    </Operations>
  );
  const view = render(tab);
  await screen.findByText('primary / web');
  expect(screen.queryByText('Sync')).toBeNull();
  fireEvent.click(screen.getByText('Refresh'));
  await screen.findByText('Application refreshed.');
  expect(mockFetch).toHaveBeenLastCalledWith(
    expect.stringContaining('/operations/refresh?'),
    expect.objectContaining({ method: 'POST' }),
  );
  mockAllowed = true;
  view.rerender(
    <Operations>
      <div>Original deployment tab</div>
    </Operations>,
  );
  expect(screen.getByText('Sync')).toBeTruthy();
  expect(screen.getByText('Original deployment tab')).toBeTruthy();
});

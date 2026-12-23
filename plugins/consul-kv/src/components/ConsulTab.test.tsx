import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import consulKvPlugin from '..';
import {
  api,
  click,
  entityRef,
  inDialog,
  info,
  plainEditor,
  readOnly,
  render,
  resetApi,
} from '../__testUtils__';

beforeEach(resetApi);

it('provides the entity tab', () => {
  expect(
    consulKvPlugin.getExtension('entity-content:consul-kv' as any),
  ).toBeDefined();
});

it('explains why the keys are not available', async () => {
  api.getInfo.mockRejectedValue(new Error('may not use the folder'));
  render();
  expect(await screen.findByText('may not use the folder')).toBeInTheDocument();
});

it('browses folders and opens a key in CodeMirror', async () => {
  render();
  await userEvent.click(await screen.findByText('db/'));
  await userEvent.click(await screen.findByText('host'));
  expect(await screen.findByText('apps/web/db/host')).toBeInTheDocument();
  await waitFor(() =>
    expect(document.querySelector('.cm-content')).toHaveTextContent('a: 1'),
  );
  await click('Cancel');
  expect(await screen.findByText('host')).toBeInTheDocument();
  await click('apps/web/');
  expect(await screen.findByText('config')).toBeInTheDocument();
});

it('filters the folder', async () => {
  render();
  await screen.findByText('config');
  await userEvent.type(screen.getByLabelText('Filter this folder'), 'DB');
  await waitFor(() => expect(screen.queryByText('config')).toBeNull());
  expect(screen.getByText('db/')).toBeInTheDocument();
});

it('deletes keys and folders after a confirmation', async () => {
  render();
  await click('Delete config');
  expect(api.deleteKey).not.toHaveBeenCalled();
  await inDialog('Delete');
  await waitFor(() =>
    expect(api.deleteKey).toHaveBeenCalledWith(entityRef, 'config', 10),
  );
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  await click('Delete db/');
  expect(await screen.findByText(/all keys and folders in it/)).toBeVisible();
  await inDialog('Delete');
  await waitFor(() =>
    expect(api.deleteFolder).toHaveBeenCalledWith(entityRef, 'db/'),
  );
});

it('hides actions that the user is not allowed to use', async () => {
  api.getInfo.mockResolvedValue({ ...info, can: readOnly });
  const { unmount } = render();
  expect(await screen.findByText('config')).toBeInTheDocument();
  expect(screen.getByText('Read-only')).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: /Create|Delete/ })).toBeNull();
  unmount();
  render('?key=config');
  expect(await plainEditor()).toHaveAttribute('readonly');
  expect(screen.queryByRole('button', { name: /Save|Delete/ })).toBeNull();
});

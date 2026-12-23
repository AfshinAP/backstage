import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import vaultKvPlugin from '..';
import {
  api,
  click,
  details,
  entityRef,
  inDialog,
  info,
  readOnly,
  render,
  resetApi,
} from '../__testUtils__';
import { diffData } from './VersionDiff';

beforeEach(resetApi);

it('provides the entity tab', () => {
  expect(
    vaultKvPlugin.getExtension('entity-content:vault-kv' as any),
  ).toBeDefined();
});

it('explains why the secrets are not available', async () => {
  api.getInfo.mockRejectedValue(new Error('may not use the folder'));
  render();
  expect(await screen.findByText('may not use the folder')).toBeInTheDocument();
});

it('browses and filters folders', async () => {
  render();
  await userEvent.click(await screen.findByText('more/'));
  await userEvent.click(await screen.findByText('token'));
  expect(await screen.findByText('apps/web/more/token')).toBeInTheDocument();
  await click('Back');
  await click('apps/web/');
  await screen.findByText('db');
  await userEvent.type(screen.getByLabelText('Filter this folder'), 'MORE');
  await waitFor(() => expect(screen.queryByText('db')).toBeNull());
  expect(screen.getByText('more/')).toBeInTheDocument();
});

it('only loads values when asked to', async () => {
  render('?secret=db');
  expect(await screen.findByText('pw')).toBeInTheDocument();
  expect(screen.queryByText('new')).toBeNull();
  expect(api.reveal).not.toHaveBeenCalled();
  await click('Show values');
  expect(await screen.findByText('new')).toBeInTheDocument();
  expect(api.reveal).toHaveBeenCalledWith(entityRef, 'db', 3);
  await userEvent.click(screen.getByRole('switch', { name: 'JSON' }));
  await waitFor(() =>
    expect(document.querySelector('.cm-content')).toHaveTextContent(
      '"pw": "new"',
    ),
  );
  await click('Hide values');
  expect(await screen.findByText('pw')).toBeInTheDocument();
  expect(document.querySelector('.cm-content')).toBeNull();
});

it('opens an old version', async () => {
  render('?secret=db');
  await click('View version 1');
  expect(
    await screen.findByText('This is not the latest version'),
  ).toBeInTheDocument();
  await click('Show values');
  expect(await screen.findByText('old')).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Edit' })).toBeNull();
  await click('Show latest version');
  expect(await screen.findByText('host')).toBeInTheDocument();
  expect(screen.queryByText('old')).toBeNull();
});

it('restores an old version', async () => {
  render('?secret=db');
  await click('Restore version 1');
  expect(api.restoreVersion).not.toHaveBeenCalled();
  await inDialog('Restore version');
  expect(api.restoreVersion).toHaveBeenCalledWith(entityRef, 'db', 1, 3);
  await waitFor(() => expect(api.getSecret).toHaveBeenCalledTimes(2));
});

it.each([
  ['Delete', 'delete', 3],
  ['Undelete', 'undelete', 2],
  ['Destroy', 'destroy', 1],
])('%s changes one version', async (label, action, version) => {
  render('?secret=db');
  await click(`${label} version ${version}`);
  await inDialog(`${label} version`);
  expect(api.changeVersions).toHaveBeenCalledWith(entityRef, action, 'db', [
    version,
  ]);
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
});

it('keeps the dialog open if an action fails', async () => {
  api.changeVersions.mockRejectedValue(new Error('Could not reach Vault'));
  render('?secret=db');
  await click('Delete version 3');
  await inDialog('Delete version');
  expect(await screen.findByText('Could not reach Vault')).toBeInTheDocument();
});

it('destroys the secret and returns to its folder', async () => {
  render('?secret=more/token');
  await click('Destroy secret');
  await inDialog('Destroy secret');
  expect(api.destroySecret).toHaveBeenCalledWith(entityRef, 'more/token');
  expect(await screen.findByText('token')).toBeInTheDocument();
});

it('compares two versions, with hidden values', async () => {
  render('?secret=db');
  await click('Compare version 1');
  expect(await screen.findByText('removed')).toBeInTheDocument();
  expect(screen.getByText('added')).toBeInTheDocument();
  expect(screen.getByText('changed')).toBeInTheDocument();
  expect(screen.queryByText('old')).toBeNull();
  await userEvent.click(screen.getByRole('switch', { name: 'Show values' }));
  expect(await screen.findByText('old')).toBeInTheDocument();
  expect(screen.getByText('new')).toBeInTheDocument();
});

it('finds changes of the type, and of keys with special names', () => {
  expect(diffData({ a: '1', b: { c: 1 } }, { a: 1, b: { c: 1 } })).toEqual([
    { id: 'a', kind: 'changed', before: '1', after: '1' },
  ]);
  expect(diffData({}, { toString: 'x' })).toEqual([
    { id: 'toString', kind: 'added', after: 'x' },
  ]);
});

it('hides actions that the user is not allowed to use', async () => {
  api.getInfo.mockResolvedValue({ ...info, can: readOnly });
  const { unmount } = render();
  expect(await screen.findByText('Read-only')).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: /Create/ })).toBeNull();
  unmount();
  // Also when the address of the editor is opened directly
  render('?secret=db&edit=');
  expect(await screen.findByText('pw')).toBeInTheDocument();
  expect(await screen.findByText('Version 1')).toBeInTheDocument();
  expect(
    screen.queryByRole('button', {
      name: /Edit|Show values|Compare|Restore|elete|Destroy/,
    }),
  ).toBeNull();
});

it('explains that the latest version is deleted', async () => {
  api.getSecret.mockResolvedValue({
    ...details,
    versions: details.versions.map(v => ({ ...v, state: 'deleted' })),
  });
  render('?secret=db');
  expect(await screen.findByText('Version 3 is deleted')).toBeInTheDocument();
  expect(api.getFields).not.toHaveBeenCalled();
  await click('Add new version');
  expect(await screen.findByText('Edit apps/web/db')).toBeInTheDocument();
  expect(api.reveal).not.toHaveBeenCalled();
});

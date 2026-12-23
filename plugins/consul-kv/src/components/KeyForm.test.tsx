import { ConflictError } from '@backstage/errors';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {
  api,
  button,
  click,
  entityRef,
  inDialog,
  plainEditor,
  render,
  resetApi,
} from '../__testUtils__';

// jsdom is very slow with CodeMirror. ConsulTab.test.tsx uses the real one.
jest.mock('./CodeEditor', () => ({
  CodeEditor: (props: { value: string }) => (
    <pre data-testid="code">{props.value}</pre>
  ),
}));

beforeEach(resetApi);

it('creates a key in the open folder', async () => {
  render('?folder=db/');
  await click('Create');
  await userEvent.type(await screen.findByLabelText(/Key or folder/), 'port');
  await userEvent.type(await plainEditor(), '5432');
  await click('Save');
  expect(api.createKey).toHaveBeenCalledWith(entityRef, 'db/port', '5432');
  expect(await screen.findByText('host')).toBeInTheDocument();
});

it('creates a folder, and refuses names that Consul URLs cannot have', async () => {
  render('?create=');
  const name = await screen.findByLabelText(/Key or folder/);
  await userEvent.type(name, '../x');
  expect(await button('Save')).toBeDisabled();
  await userEvent.clear(name);
  await userEvent.type(name, 'cache/');
  expect(screen.queryByRole('switch', { name: 'Code' })).toBeNull();
  await click('Save');
  expect(api.createKey).toHaveBeenCalledWith(entityRef, 'cache/', '');
});

it('saves a change and keeps Windows line endings', async () => {
  api.getValue.mockResolvedValue({
    key: 'config',
    value: 'a\r\nb',
    modifyIndex: 10,
  });
  render('?key=config');
  const editor = await plainEditor();
  expect(await button('Save')).toBeDisabled();
  await userEvent.type(editor, '{Enter}c');
  await click('Save');
  expect(api.updateKey).toHaveBeenCalledWith(
    entityRef,
    'config',
    'a\r\nb\r\nc',
    10,
  );
});

it('keeps the text on a conflict until the latest version is loaded', async () => {
  api.updateKey.mockRejectedValue(new ConflictError('changed'));
  render('?key=config');
  await userEvent.type(await plainEditor(), '2');
  await click('Save');
  expect(
    await screen.findByText('Someone else changed this key'),
  ).toBeInTheDocument();
  expect(screen.getByRole('textbox', { name: 'Value' })).toHaveValue('a: 12');
  api.getValue.mockResolvedValue({
    key: 'config',
    value: 'latest',
    modifyIndex: 11,
  });
  await click('Load latest version');
  await waitFor(() =>
    expect(screen.getByTestId('code')).toHaveTextContent('latest'),
  );
});

it('asks before discarding changes', async () => {
  render('?key=config');
  await userEvent.type(await plainEditor(), '2');
  await click('Cancel');
  await inDialog('Keep editing');
  expect(screen.getByRole('textbox', { name: 'Value' })).toHaveValue('a: 12');
  await click('Cancel');
  await inDialog('Discard');
  expect(await screen.findByText('db/')).toBeInTheDocument();
  expect(api.updateKey).not.toHaveBeenCalled();
});

it('deletes the open key', async () => {
  render('?key=db/host');
  await click('Delete');
  await inDialog('Delete key');
  expect(api.deleteKey).toHaveBeenCalledWith(entityRef, 'db/host', 10);
  expect(await screen.findByText('host')).toBeInTheDocument();
});

it('does not offer to edit values that are not text', async () => {
  api.getValue.mockResolvedValue({ key: 'config', modifyIndex: 10 });
  render('?key=config');
  expect(await screen.findByText(/This value is not text/)).toBeInTheDocument();
  expect(screen.queryByRole('switch', { name: 'Code' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
  expect(await button('Delete')).toBeEnabled();
});

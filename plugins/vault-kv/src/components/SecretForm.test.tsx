import { ConflictError } from '@backstage/errors';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {
  api,
  button,
  click,
  details,
  entityRef,
  inDialog,
  render,
  resetApi,
} from '../__testUtils__';

// jsdom is very slow with CodeMirror. VaultTab.test.tsx uses the real one.
jest.mock('./CodeEditor', () => ({
  CodeEditor: (props: { value: string; onChange: (value: string) => void }) => (
    <textarea
      aria-label="JSON text"
      value={props.value}
      onChange={event => props.onChange(event.target.value)}
    />
  ),
}));

beforeEach(resetApi);

const SAVE = 'Save as new version';
const json = () => screen.findByLabelText('JSON text');
const setJson = async (value: string) =>
  fireEvent.change(await json(), { target: { value } });
const jsonSwitch = () => screen.findByRole('switch', { name: 'JSON' });
const field = (name: string) => screen.findByRole('textbox', { name });

it('creates a secret from keys and values', async () => {
  render('?folder=more/');
  await click('Create secret');
  await userEvent.type(await screen.findByLabelText(/Name/), 'api');
  await userEvent.type(await field('Key 1'), 'a');
  await userEvent.type(await field('Value 1'), 'x{Enter}y');
  await click('Add key');
  await click('Save');
  expect(api.createSecret).toHaveBeenCalledWith(entityRef, 'more/api', {
    a: 'x\ny',
  });
  expect(await screen.findByText('apps/web/more/api')).toBeInTheDocument();
});

it('refuses bad names and duplicate keys', async () => {
  render('?create=');
  const name = await screen.findByLabelText(/Name/);
  await userEvent.type(name, '../x');
  await userEvent.type(await field('Key 1'), 'a');
  expect(await button('Save')).toBeDisabled();
  await userEvent.clear(name);
  await userEvent.type(name, 'x/');
  expect(await button('Save')).toBeDisabled();
  await userEvent.type(name, 'y');
  expect(await button('Save')).toBeEnabled();
  await click('Add key');
  await userEvent.type(await field('Key 2'), 'a');
  expect(await screen.findByText("The key 'a' is used twice")).toBeVisible();
  expect(await button('Save')).toBeDisabled();
});

it('edits values, which stay hidden until needed', async () => {
  render('?secret=db');
  await click('Edit');
  expect(await screen.findByDisplayValue('pw')).toBeInTheDocument();
  expect(screen.queryByDisplayValue('new')).toBeNull();
  expect(await button(SAVE)).toBeDisabled();
  await click('Show pw');
  await userEvent.type(await screen.findByDisplayValue('new'), '2');
  await click('Remove host');
  await click(SAVE);
  expect(api.updateSecret).toHaveBeenCalledWith(
    entityRef,
    'db',
    { pw: 'new2' },
    3,
  );
});

it('keeps Windows line endings', async () => {
  api.reveal.mockResolvedValue({
    path: 'db',
    version: 3,
    data: { pem: 'a\r\nb' },
  });
  render('?secret=db&edit=');
  await click('Show pem');
  await userEvent.type(await field('Value 1'), '{Enter}c');
  await click(SAVE);
  expect(api.updateSecret.mock.calls[0][2]).toEqual({ pem: 'a\r\nb\r\nc' });
});

it('switches between keys and JSON without losing changes', async () => {
  render('?secret=db&edit=');
  await userEvent.click(await jsonSwitch());
  expect(await json()).toHaveValue(
    '{\n  "host": "localhost",\n  "pw": "new"\n}',
  );
  await setJson('{"pw":"3"}');
  await userEvent.click(await jsonSwitch());
  expect(await field('Key 1')).toHaveValue('pw');
  expect(await field('Value 1')).toHaveValue('3');
  await click(SAVE);
  expect(api.updateSecret.mock.calls[0][2]).toEqual({ pw: '3' });
});

it('only offers JSON for values that are not text', async () => {
  api.reveal.mockResolvedValue({
    path: 'db',
    version: 3,
    data: { port: 5432 },
  });
  render('?secret=db&edit=');
  await json();
  expect(await jsonSwitch()).toBeDisabled();
  await setJson('{"port":5433}');
  await click(SAVE);
  expect(api.updateSecret.mock.calls[0][2]).toEqual({ port: 5433 });
});

it.each([
  ['{', 'This is not valid JSON'],
  ['[]', /must be an object/],
  ['{"":"x"}', 'Every value needs a key'],
  ['{"a":9007199254740993}', /too large to be handled exactly/],
])('refuses the JSON %s', async (text, message) => {
  render('?secret=db&edit=');
  await userEvent.click(await jsonSwitch());
  await setJson(text);
  expect(await screen.findByText(message)).toBeInTheDocument();
  expect(await button(SAVE)).toBeDisabled();
  expect(await jsonSwitch()).toBeDisabled();
});

it('keeps changes on a conflict until the latest version is loaded', async () => {
  api.updateSecret.mockRejectedValue(new ConflictError('changed'));
  render('?secret=db&edit=');
  await click('Show pw');
  await userEvent.type(await screen.findByDisplayValue('new'), '2');
  await click(SAVE);
  expect(
    await screen.findByText('Someone else changed this secret'),
  ).toBeInTheDocument();
  expect(screen.getByDisplayValue('new2')).toBeInTheDocument();
  api.getSecret.mockResolvedValue({
    ...details,
    currentVersion: 4,
    versions: [
      { version: 4, createdTime: '2026-01-02T00:00:00Z', state: 'available' },
      ...details.versions,
    ],
  });
  api.reveal.mockResolvedValue({
    path: 'db',
    version: 4,
    data: { latest: 'x' },
  });
  await click('Load latest version');
  expect(await screen.findByDisplayValue('latest')).toBeInTheDocument();
  await waitFor(() => expect(screen.queryByDisplayValue('new2')).toBeNull());
});

it('asks before discarding changes', async () => {
  render('?secret=db&edit=');
  await click('Remove host');
  await click('Cancel');
  await inDialog('Keep editing');
  expect(screen.getByDisplayValue('pw')).toBeInTheDocument();
  await click('Cancel');
  await inDialog('Discard');
  expect(await screen.findByText('apps/web/db')).toBeInTheDocument();
  expect(api.updateSecret).not.toHaveBeenCalled();
});

import { NotFoundError } from '@backstage/errors';
import { renderInTestApp } from '@backstage/frontend-test-utils';
import {
  SecretsContextProvider,
  useTemplateSecrets,
} from '@backstage/plugin-scaffolder-react';
import type { SecretChange } from '@internal/backstage-plugin-vault-kv-common';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import {
  api,
  button,
  click,
  entityRef,
  info,
  resetApi,
} from '../__testUtils__';
import { vaultKvApiRef } from '../api';
import { validateVaultChanges, VaultChangesEditor } from './VaultChangesEditor';

const system = 'system:default/shop';
const update: SecretChange = {
  component: entityRef,
  path: 'db',
  action: 'update',
  currentVersion: 3,
  fields: ['host', 'pw'],
};

let secrets: Record<string, string>;
const values = () => JSON.parse(secrets.vaultChanges || '[]');

beforeEach(() => {
  resetApi();
  secrets = {};
  api.listComponents.mockResolvedValue([{ entityRef, title: 'web', info }]);
});

const render = (initial?: object, initialSecrets?: Record<string, string>) => {
  const onChange = jest.fn();
  const Wrapper = () => {
    const [formData, setFormData] = useState<any>(initial);
    secrets = useTemplateSecrets().secrets;
    return (
      <VaultChangesEditor
        {...({
          formContext: { formData: { system } },
          uiSchema: {},
          formData,
          onChange: (value: any) => {
            onChange(value);
            setFormData(value);
          },
        } as any)}
      />
    );
  };
  renderInTestApp(
    <SecretsContextProvider initialSecrets={initialSecrets}>
      <Wrapper />
    </SecretsContextProvider>,
    { apis: [[vaultKvApiRef, api]] },
  );
  return onChange;
};

it('keeps values out of the form data, and writes nothing', async () => {
  const onChange = render();
  await userEvent.click(await screen.findByText('db'));
  await click('Show pw');
  await userEvent.type(await screen.findByDisplayValue('new'), '-s3cret');
  await click('Remove host');
  await click('Add to draft');
  expect(onChange).toHaveBeenLastCalledWith({ system, changes: [update] });
  expect(values()).toEqual([
    { component: entityRef, path: 'db', data: { pw: 'new-s3cret' } },
  ]);
  expect(JSON.stringify(onChange.mock.calls)).not.toContain('s3cret');

  // Editing goes on with the draft, not with the values in Vault.
  await click('Edit draft of apps/web/db');
  await click('Show pw');
  expect(await screen.findByDisplayValue('new-s3cret')).toBeInTheDocument();
  await click('Cancel');
  expect(values()).toHaveLength(1);

  await click('Remove draft of apps/web/db');
  expect(onChange).toHaveBeenLastCalledWith({ system, changes: [] });
  expect(values()).toEqual([]);
  expect(api.updateSecret).not.toHaveBeenCalled();
});

it('drafts a new secret', async () => {
  const onChange = render();
  await click('Create secret');
  await userEvent.type(await screen.findByLabelText(/Name/), 'api');
  await userEvent.type(
    await screen.findByRole('textbox', { name: 'Key 1' }),
    'token',
  );
  await click('Add to draft');
  expect(onChange).toHaveBeenLastCalledWith({
    system,
    changes: [
      {
        component: entityRef,
        path: 'api',
        action: 'create',
        fields: ['token'],
      },
    ],
  });
  expect(values()[0].data).toEqual({ token: '' });
  expect(api.createSecret).not.toHaveBeenCalled();
});

it('drops drafts whose values are gone', async () => {
  const onChange = render({ system, changes: [update] });
  expect(
    await screen.findByText('Some drafts were removed'),
  ).toBeInTheDocument();
  expect(onChange).toHaveBeenLastCalledWith({ system, changes: [] });
});

it('drops changes and values of another system', async () => {
  const onChange = render(
    { system: 'system:default/b', changes: [update] },
    {
      vaultChanges: JSON.stringify([
        { component: entityRef, path: 'db', data: { pw: 'x' } },
      ]),
    },
  );
  await waitFor(() =>
    expect(onChange).toHaveBeenCalledWith({ system, changes: [] }),
  );
  expect(values()).toEqual([]);
});

it('only opens secrets that the user may edit', async () => {
  api.listComponents.mockResolvedValue([
    {
      entityRef,
      title: 'web',
      info: { ...info, can: { ...info.can, reveal: false } },
    },
  ]);
  render();
  expect(await screen.findByText(/not allowed to edit/)).toBeInTheDocument();
  await userEvent.click(await screen.findByText('db'));
  expect(await button('Create secret')).toBeInTheDocument();
  expect(api.reveal).not.toHaveBeenCalled();
});

describe('validation', () => {
  const validate = async (data: unknown, formData: object = {}) => {
    const addError = jest.fn();
    await validateVaultChanges(
      data as any,
      { addError } as any,
      {
        apiHolder: { get: () => api },
        formData: { vault: data, ...formData },
        uiSchema: {
          'ui:options': { requireChangeIn: ['values', 'consul', 'vault'] },
        },
      } as any,
    );
    return addError.mock.calls.flat();
  };
  const none = { system, changes: [] };

  it('needs a change on any of the pages', async () => {
    expect(await validate(none, { values: none })).toEqual([
      expect.stringContaining('Change at least one value'),
    ]);
    expect(await validate(none, { consul: { changes: [{}] } })).toEqual([]);
    expect(await validate({ system, changes: [update] })).toEqual([]);
  });

  it('refuses open secrets and outdated drafts', async () => {
    expect(await validate({ ...none, isEditing: true })).toHaveLength(1);
    expect(
      await validate({ system, changes: [{ ...update, currentVersion: 2 }] }),
    ).toEqual([expect.stringContaining('changed by someone else')]);
    expect(
      await validate({ system, changes: [{ ...update, action: 'create' }] }),
    ).toEqual([expect.stringContaining('already exists')]);
    api.getSecret.mockRejectedValue(new NotFoundError('no'));
    expect(await validate({ system, changes: [update] })).toEqual([
      expect.stringContaining('was deleted'),
    ]);
  });
});

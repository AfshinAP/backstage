import { NotFoundError } from '@backstage/errors';
import { renderInTestApp } from '@backstage/frontend-test-utils';
import type { KvChange } from '@internal/backstage-plugin-consul-kv-common';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import {
  api,
  button,
  click,
  entityRef,
  info,
  plainEditor,
  resetApi,
} from '../__testUtils__';
import { consulKvApiRef } from '../api';
import {
  ConsulChangesEditor,
  validateConsulChanges,
} from './ConsulChangesEditor';

jest.mock('../components/CodeEditor', () => ({
  CodeEditor: (props: { value: string }) => <pre>{props.value}</pre>,
}));

const system = 'system:default/shop';
const update: KvChange = {
  component: entityRef,
  key: 'config',
  action: 'update',
  modifyIndex: 10,
  value: 'a: 12',
};

beforeEach(() => {
  resetApi();
  api.listComponents.mockResolvedValue([
    { entityRef, title: 'web', info },
    { entityRef: 'component:default/x', title: 'x', problem: 'not yours' },
  ]);
});

const render = (initial?: object) => {
  const onChange = jest.fn();
  const onSubmit = jest.fn(event => event.preventDefault());
  const Wrapper = () => {
    const [formData, setFormData] = useState<any>(initial);
    return (
      <form onSubmit={onSubmit}>
        <ConsulChangesEditor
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
        <button type="submit">Next</button>
      </form>
    );
  };
  renderInTestApp(<Wrapper />, { apis: [[consulKvApiRef, api]] });
  return { onChange, onSubmit };
};

it('drafts a change without writing it, and can edit and remove it', async () => {
  const { onChange } = render();
  expect(await screen.findByText('not yours')).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: /Delete/ })).toBeNull();
  await userEvent.click(await screen.findByText('config'));
  expect(onChange).toHaveBeenLastCalledWith({
    system,
    changes: [],
    isEditing: true,
  });
  await userEvent.type(await plainEditor(), '2');
  await click('Add to draft');
  expect(onChange).toHaveBeenLastCalledWith({ system, changes: [update] });

  await click('Edit draft of apps/web/config');
  await userEvent.type(await plainEditor(), '3');
  await click('Add to draft');
  expect(onChange).toHaveBeenLastCalledWith({
    system,
    changes: [{ ...update, value: 'a: 123' }],
  });

  await click('Remove draft of apps/web/config');
  expect(onChange).toHaveBeenLastCalledWith({ system, changes: [] });
  expect(api.updateKey).not.toHaveBeenCalled();
  expect(api.createKey).not.toHaveBeenCalled();
});

it('drafts a new key, and Enter does not leave the page', async () => {
  const { onChange, onSubmit } = render();
  await click('Create');
  const name = await screen.findByLabelText(/Key/);
  await userEvent.type(name, 'cache/');
  expect(await button('Add to draft')).toBeDisabled();
  await userEvent.type(name, 'ttl{Enter}');
  expect(onSubmit).not.toHaveBeenCalled();
  await userEvent.type(await plainEditor(), '5');
  await click('Add to draft');
  expect(onChange).toHaveBeenLastCalledWith({
    system,
    changes: [
      { component: entityRef, key: 'cache/ttl', action: 'create', value: '5' },
    ],
  });
});

it('keeps the draft when editing is cancelled', async () => {
  const { onChange } = render({ system, changes: [update] });
  await click('Edit draft of apps/web/config');
  await click('Cancel');
  expect(onChange).toHaveBeenLastCalledWith({ system, changes: [update] });
});

it('drops changes that were made for another system', async () => {
  const { onChange } = render({
    system: 'system:default/b',
    changes: [update],
  });
  await waitFor(() =>
    expect(onChange).toHaveBeenCalledWith({ system, changes: [] }),
  );
  expect(await screen.findByText('No changes yet')).toBeInTheDocument();
});

describe('validation', () => {
  const validate = async (data: unknown) => {
    const addError = jest.fn();
    await validateConsulChanges(
      data as any,
      { addError } as any,
      { apiHolder: { get: () => api } } as any,
    );
    return addError.mock.calls.flat();
  };
  const create = { ...update, action: 'create', modifyIndex: undefined };

  it('accepts no changes and a current version', async () => {
    expect(await validate({ system, changes: [] })).toEqual([]);
    expect(await validate({ system, changes: [update] })).toEqual([]);
  });

  it('refuses open keys and outdated drafts', async () => {
    expect(
      await validate({ system, changes: [], isEditing: true }),
    ).toHaveLength(1);
    expect(
      await validate({ system, changes: [{ ...update, modifyIndex: 9 }] }),
    ).toEqual([expect.stringContaining('changed by someone else')]);
    expect(await validate({ system, changes: [create] })).toEqual([
      expect.stringContaining('already exists'),
    ]);
  });

  it('knows missing keys', async () => {
    api.getValue.mockRejectedValue(new NotFoundError('no'));
    expect(await validate({ system, changes: [create] })).toEqual([]);
    expect(await validate({ system, changes: [update] })).toEqual([
      expect.stringContaining('was deleted'),
    ]);
  });
});

import { renderInTestApp } from '@backstage/frontend-test-utils';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import { useState } from 'react';
import { type HelmValuesApi, helmValuesApiRef } from '../api';
import { AccessibleSystemPicker } from './AccessibleSystemPicker';
import { HelmValuesDiff } from './HelmValuesDiff';
import { HelmValuesEditor, validateEditor } from './HelmValuesEditor';

const system = 'system:default/payments';
const file = 'prod/values.yaml';
const change = {
  file,
  path: ['replicaCount'],
  oldValue: 2,
  newValue: 3,
};

const api: jest.Mocked<HelmValuesApi> = {
  listSystems: jest.fn(),
  getValues: jest.fn(),
  getDiffs: jest.fn(),
};

beforeEach(() => {
  jest.resetAllMocks();
  api.getValues.mockImplementation(async ref => ({
    system: ref,
    commit: 'abc',
    files: [
      {
        path: file,
        title: 'Production',
        keys: [
          {
            path: ['replicaCount'],
            title: 'Replicas',
            type: 'integer',
            maximum: 5,
            value: 2,
          },
          { path: ['tag'], title: 'Image tag', type: 'string', value: 'v1' },
        ],
      },
    ],
  }));
});

describe('AccessibleSystemPicker', () => {
  const render = () =>
    renderInTestApp(
      <AccessibleSystemPicker
        {...({ schema: { title: 'System' }, onChange: jest.fn() } as any)}
      />,
      { apis: [[helmValuesApiRef, api]] },
    );

  it('offers the systems from the backend', async () => {
    api.listSystems.mockResolvedValue([
      { entityRef: system, title: 'Payments' },
    ]);
    render();
    expect(await screen.findByText('Select a system')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /System/ }));
    expect(
      await screen.findByRole('option', { name: 'Payments' }),
    ).toBeInTheDocument();
  });

  it('explains an empty list', async () => {
    api.listSystems.mockResolvedValue([]);
    render();
    expect(await screen.findByText('No systems available')).toBeInTheDocument();
  });
});

describe('HelmValuesDiff', () => {
  const render = (values: object) =>
    renderInTestApp(
      <HelmValuesDiff
        {...({ formContext: { formData: { values } }, uiSchema: {} } as any)}
      />,
      { apis: [[helmValuesApiRef, api]] },
    );

  it('shows the changed files', async () => {
    api.getDiffs.mockResolvedValue([
      { source: 'Helm values', name: file, kind: 'changed', patch: '' },
    ]);
    render({ system, changes: [change] });
    expect(
      await screen.findByRole('region', { name: file }),
    ).toBeInTheDocument();
    expect(api.getDiffs).toHaveBeenCalledWith(system, [change]);
  });

  it('asks for nothing without changes', () => {
    render({ system, changes: [] });
    expect(api.getDiffs).not.toHaveBeenCalled();
  });
});

describe('HelmValuesEditor', () => {
  const render = (initial?: object, selected: string | undefined = system) => {
    const onChange = jest.fn();
    const Wrapper = () => {
      const [formData, setFormData] = useState<any>(initial);
      return (
        <HelmValuesEditor
          {...({
            formContext: { formData: { system: selected } },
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
    renderInTestApp(<Wrapper />, { apis: [[helmValuesApiRef, api]] });
    return onChange;
  };

  it('returns changed keys only, and drops a change that is undone', async () => {
    const onChange = render();
    const replicas = await screen.findByLabelText(/Replicas/);
    expect(replicas).toHaveValue('2');

    fireEvent.change(replicas, { target: { value: '3' } });
    expect(onChange).toHaveBeenLastCalledWith({ system, changes: [change] });
    fireEvent.change(replicas, { target: { value: '2' } });
    expect(onChange).toHaveBeenLastCalledWith({ system, changes: [] });
  });

  it('shows why a value is not allowed', async () => {
    render();
    const replicas = await screen.findByLabelText(/Replicas/);
    fireEvent.change(replicas, { target: { value: '9' } });
    expect(
      await screen.findByText('Replicas must be at most 5'),
    ).toBeInTheDocument();
  });

  it('drops changes that were made for another system', async () => {
    const onChange = render({
      system: 'system:default/other',
      changes: [change],
    });
    await waitFor(() =>
      expect(onChange).toHaveBeenCalledWith({ system, changes: [] }),
    );
    expect(await screen.findByLabelText(/Replicas/)).toHaveValue('2');
  });
});

describe('validateEditor', () => {
  const validate = async (data: unknown) => {
    const addError = jest.fn();
    await validateEditor(
      data as any,
      { addError } as any,
      { apiHolder: { get: () => api } } as any,
    );
    return addError.mock.calls.flat();
  };

  it('accepts a valid change', async () => {
    expect(await validate({ system, changes: [change] })).toEqual([]);
  });

  it('accepts no changes', async () => {
    expect(await validate({ system, changes: [] })).toEqual([]);
  });

  it.each([
    [
      { system, changes: [{ ...change, newValue: 9 }] },
      'Replicas must be at most 5',
    ],
    [
      { system, changes: [{ ...change, oldValue: 1 }] },
      'Replicas was changed by someone else. Reload the page',
    ],
    [
      { system, changes: [{ ...change, path: ['secret'] }] },
      'secret can no longer be edited',
    ],
  ])('rejects %j', async (data, message) => {
    expect(await validate(data)).toEqual([message]);
  });
});

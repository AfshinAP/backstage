import { renderInTestApp } from '@backstage/frontend-test-utils';
import { EntityProvider } from '@backstage/plugin-catalog-react';
import type { KvInfo } from '@internal/backstage-plugin-consul-kv-common';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { type ConsulKvApi, consulKvApiRef } from '../api';
import { ConsulTab } from '../components/ConsulTab';

export const entityRef = 'component:default/web';
const entity = {
  apiVersion: 'backstage.io/v1alpha1',
  kind: 'Component',
  metadata: {
    name: 'web',
    annotations: { 'consul.io/kv-prefix': 'apps/web' },
  },
};
export const info: KvInfo = {
  entityRef,
  prefix: 'apps/web/',
  can: { create: true, update: true, delete: true },
};
export const readOnly = { create: false, update: false, delete: false };

export const api: jest.Mocked<ConsulKvApi> = {
  listComponents: jest.fn(),
  getInfo: jest.fn(),
  list: jest.fn(),
  getValue: jest.fn(),
  createKey: jest.fn(),
  updateKey: jest.fn(),
  deleteKey: jest.fn(),
  deleteFolder: jest.fn(),
};

/** Answers like a small Consul folder. */
export function resetApi() {
  jest.resetAllMocks();
  api.getInfo.mockResolvedValue(info);
  api.list.mockImplementation(async (_, folder) =>
    folder === 'db/'
      ? { folders: [], keys: ['db/host'], incomplete: false }
      : { folders: ['db/'], keys: ['config'], incomplete: false },
  );
  api.getValue.mockImplementation(async (_, key) => ({
    key,
    value: 'a: 1',
    modifyIndex: 10,
  }));
}

export const render = (query = '') =>
  renderInTestApp(
    <EntityProvider entity={entity}>
      <ConsulTab />
    </EntityProvider>,
    {
      apis: [[consulKvApiRef, api]],
      initialRouteEntries: [`/${query}`],
    },
  );
export const button = (name: string) => screen.findByRole('button', { name });
export const click = async (name: string) =>
  userEvent.click(await button(name));
/** Switches from CodeMirror to the plain text box, which jsdom can handle. */
export const plainEditor = async () => {
  await userEvent.click(await screen.findByRole('switch', { name: 'Code' }));
  return screen.findByRole('textbox', { name: 'Value' });
};
export const inDialog = async (name: string) =>
  userEvent.click(
    within(await screen.findByRole('dialog')).getByRole('button', { name }),
  );

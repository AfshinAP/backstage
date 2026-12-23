import { renderInTestApp } from '@backstage/frontend-test-utils';
import { EntityProvider } from '@backstage/plugin-catalog-react';
import type {
  SecretData,
  SecretDetails,
  VaultInfo,
} from '@internal/backstage-plugin-vault-kv-common';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { type VaultKvApi, vaultKvApiRef } from '../api';
import { VaultTab } from '../components/VaultTab';

export const entityRef = 'component:default/web';
const entity = {
  apiVersion: 'backstage.io/v1alpha1',
  kind: 'Component',
  metadata: {
    name: 'web',
    annotations: { 'vault.io/secrets-path': 'apps/web' },
  },
};
export const info: VaultInfo = {
  entityRef,
  engine: 'secret',
  path: 'apps/web/',
  can: {
    reveal: true,
    create: true,
    update: true,
    delete: true,
    destroy: true,
  },
};
export const readOnly = {
  reveal: false,
  create: false,
  update: false,
  delete: false,
  destroy: false,
};
const createdTime = '2026-01-01T00:00:00Z';
export const details: SecretDetails = {
  path: 'db',
  currentVersion: 3,
  versions: [
    { version: 3, createdTime, state: 'available' },
    { version: 2, createdTime, state: 'deleted' },
    { version: 1, createdTime, state: 'available' },
  ],
  customMetadata: {},
};
export const values: Record<number, SecretData> = {
  3: { host: 'localhost', pw: 'new' },
  1: { pw: 'old', user: 'me' },
};

export const api: jest.Mocked<VaultKvApi> = {
  listComponents: jest.fn(),
  getInfo: jest.fn(),
  list: jest.fn(),
  getSecret: jest.fn(),
  getFields: jest.fn(),
  reveal: jest.fn(),
  createSecret: jest.fn(),
  updateSecret: jest.fn(),
  restoreVersion: jest.fn(),
  changeVersions: jest.fn(),
  destroySecret: jest.fn(),
};

/** Answers like a small Vault folder. */
export function resetApi() {
  jest.resetAllMocks();
  api.getInfo.mockResolvedValue(info);
  api.list.mockImplementation(async (_, folder) =>
    folder === 'more/'
      ? { folders: [], secrets: ['more/token'] }
      : { folders: ['more/'], secrets: ['db'] },
  );
  api.getSecret.mockImplementation(async (_, path) => ({ ...details, path }));
  api.getFields.mockImplementation(async (_ref, _path, version) => ({
    fields: Object.keys(values[version]),
  }));
  api.reveal.mockImplementation(async (_, path, version) => ({
    path,
    version,
    data: values[version],
  }));
}

export const render = (query = '') =>
  renderInTestApp(
    <EntityProvider entity={entity}>
      <VaultTab />
    </EntityProvider>,
    {
      apis: [[vaultKvApiRef, api]],
      initialRouteEntries: [`/${query}`],
    },
  );
export const button = (name: string) => screen.findByRole('button', { name });
export const click = async (name: string) =>
  userEvent.click(await button(name));
export const inDialog = async (name: string) =>
  userEvent.click(
    within(await screen.findByRole('dialog')).getByRole('button', { name }),
  );

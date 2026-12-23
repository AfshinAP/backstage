import {
  ApiBlueprint,
  createFrontendPlugin,
  discoveryApiRef,
  fetchApiRef,
} from '@backstage/frontend-plugin-api';
import { EntityContentBlueprint } from '@backstage/plugin-catalog-react/alpha';
import { FormFieldBlueprint } from '@backstage/plugin-scaffolder-react/alpha';
import { VAULT_PATH_ANNOTATION } from '@internal/backstage-plugin-vault-kv-common';
import { vaultKvApiRef, VaultKvClient } from './api';

const vaultKvApi = ApiBlueprint.make({
  params: defineParams =>
    defineParams({
      api: vaultKvApiRef,
      deps: { discoveryApi: discoveryApiRef, fetchApi: fetchApiRef },
      factory: deps => new VaultKvClient(deps),
    }),
});

const vaultEntityContent = EntityContentBlueprint.make({
  params: {
    path: '/vault',
    title: 'Vault',
    group: 'development',
    filter: entity =>
      entity.kind.toLocaleLowerCase('en-US') === 'component' &&
      Boolean(entity.metadata.annotations?.[VAULT_PATH_ANNOTATION]),
    loader: () => import('./components/VaultTab').then(m => <m.VaultTab />),
  },
});

const vaultChangesEditor = FormFieldBlueprint.make({
  name: 'vault-changes-editor',
  params: {
    field: () =>
      import('./fields/VaultChangesEditor').then(
        m => m.vaultChangesEditorField,
      ),
  },
});

const vaultChangesDiff = FormFieldBlueprint.make({
  name: 'vault-changes-diff',
  params: {
    field: () =>
      import('./fields/VaultChangesDiff').then(m => m.vaultChangesDiffField),
  },
});

export const vaultKvPlugin = createFrontendPlugin({
  pluginId: 'vault-kv',
  info: { packageJson: () => import('../package.json') },
  extensions: [
    vaultKvApi,
    vaultEntityContent,
    vaultChangesEditor,
    vaultChangesDiff,
  ],
});

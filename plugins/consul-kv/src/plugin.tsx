import {
  ApiBlueprint,
  createFrontendPlugin,
  discoveryApiRef,
  fetchApiRef,
} from '@backstage/frontend-plugin-api';
import { EntityContentBlueprint } from '@backstage/plugin-catalog-react/alpha';
import { FormFieldBlueprint } from '@backstage/plugin-scaffolder-react/alpha';
import { CONSUL_KV_PREFIX_ANNOTATION } from '@internal/backstage-plugin-consul-kv-common';
import { consulKvApiRef, ConsulKvClient } from './api';

const consulKvApi = ApiBlueprint.make({
  params: defineParams =>
    defineParams({
      api: consulKvApiRef,
      deps: { discoveryApi: discoveryApiRef, fetchApi: fetchApiRef },
      factory: deps => new ConsulKvClient(deps),
    }),
});

const consulEntityContent = EntityContentBlueprint.make({
  params: {
    path: '/consul',
    title: 'Consul',
    group: 'development',
    filter: entity =>
      entity.kind.toLocaleLowerCase('en-US') === 'component' &&
      Boolean(entity.metadata.annotations?.[CONSUL_KV_PREFIX_ANNOTATION]),
    loader: () => import('./components/ConsulTab').then(m => <m.ConsulTab />),
  },
});

const consulChangesEditor = FormFieldBlueprint.make({
  name: 'consul-changes-editor',
  params: {
    field: () =>
      import('./fields/ConsulChangesEditor').then(
        m => m.consulChangesEditorField,
      ),
  },
});

const consulChangesDiff = FormFieldBlueprint.make({
  name: 'consul-changes-diff',
  params: {
    field: () =>
      import('./fields/ConsulChangesDiff').then(m => m.consulChangesDiffField),
  },
});

export const consulKvPlugin = createFrontendPlugin({
  pluginId: 'consul-kv',
  info: { packageJson: () => import('../package.json') },
  extensions: [
    consulKvApi,
    consulEntityContent,
    consulChangesEditor,
    consulChangesDiff,
  ],
});

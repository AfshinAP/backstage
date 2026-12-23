import {
  ApiBlueprint,
  createFrontendPlugin,
  discoveryApiRef,
  fetchApiRef,
} from '@backstage/frontend-plugin-api';
import { FormFieldBlueprint } from '@backstage/plugin-scaffolder-react/alpha';
import { helmValuesApiRef, HelmValuesClient } from './api';

const helmValuesApi = ApiBlueprint.make({
  params: defineParams =>
    defineParams({
      api: helmValuesApiRef,
      deps: { discoveryApi: discoveryApiRef, fetchApi: fetchApiRef },
      factory: deps => new HelmValuesClient(deps),
    }),
});

const accessibleSystemPicker = FormFieldBlueprint.make({
  name: 'accessible-system-picker',
  params: {
    field: () =>
      import('./fields/AccessibleSystemPicker').then(
        m => m.accessibleSystemPickerField,
      ),
  },
});

const helmValuesEditor = FormFieldBlueprint.make({
  name: 'helm-values-editor',
  params: {
    field: () =>
      import('./fields/HelmValuesEditor').then(m => m.helmValuesEditorField),
  },
});

const helmValuesDiff = FormFieldBlueprint.make({
  name: 'helm-values-diff',
  params: {
    field: () =>
      import('./fields/HelmValuesDiff').then(m => m.helmValuesDiffField),
  },
});

export const helmValuesPlugin = createFrontendPlugin({
  pluginId: 'helm-values',
  info: { packageJson: () => import('../package.json') },
  extensions: [
    helmValuesApi,
    accessibleSystemPicker,
    helmValuesEditor,
    helmValuesDiff,
  ],
});

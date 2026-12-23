import type { Entity } from '@backstage/catalog-model';
import {
  ApiBlueprint,
  createFrontendModule,
  discoveryApiRef,
  fetchApiRef,
  identityApiRef,
} from '@backstage/frontend-plugin-api';
import { EntityContentBlueprint } from '@backstage/plugin-catalog-react/alpha';
import {
  KUBERNETES_ANNOTATION,
  KUBERNETES_LABEL_SELECTOR_QUERY_ANNOTATION,
} from '@backstage/plugin-kubernetes-common';
import { workloadsApiRef, WorkloadsClient } from './api';

const workloadsApi = ApiBlueprint.make({
  name: 'workloads',
  params: defineParams =>
    defineParams({
      api: workloadsApiRef,
      deps: {
        discoveryApi: discoveryApiRef,
        fetchApi: fetchApiRef,
        identityApi: identityApiRef,
      },
      factory: deps => new WorkloadsClient(deps),
    }),
});

export function hasWorkloads({ kind, metadata }: Entity): boolean {
  const annotations = metadata.annotations ?? {};
  switch (kind.toLocaleLowerCase('en-US')) {
    case 'system':
      return true;
    case 'component':
      return Boolean(
        annotations[KUBERNETES_ANNOTATION] ||
          annotations[KUBERNETES_LABEL_SELECTOR_QUERY_ANNOTATION],
      );
    default:
      return false;
  }
}

/** Has the same name as the tab of the core plugin, and so replaces it. */
const workloadsEntityContent = EntityContentBlueprint.make({
  name: 'kubernetes',
  params: {
    path: '/kubernetes',
    title: 'Kubernetes',
    group: 'deployment',
    filter: hasWorkloads,
    loader: () =>
      import('./components/KubernetesTab').then(m => <m.KubernetesTab />),
  },
});

export const kubernetesWorkloadsModule = createFrontendModule({
  pluginId: 'kubernetes',
  extensions: [workloadsApi, workloadsEntityContent],
});

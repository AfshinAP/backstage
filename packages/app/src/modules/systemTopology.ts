import { createFrontendModule } from '@backstage/frontend-plugin-api';
import topology from '@backstage-community/plugin-topology';
import { systemDeploymentTab } from '@internal/backstage-system-deployments-react';

export const systemTopology = createFrontendModule({
  pluginId: 'topology',
  extensions: [
    systemDeploymentTab(
      topology,
      'entity-content:topology/topology',
      entity => {
        const annotations = entity.metadata.annotations;
        return Boolean(
          annotations?.['backstage.io/kubernetes-id'] ||
            annotations?.['backstage.io/kubernetes-label-selector'],
        );
      },
    ),
  ],
});

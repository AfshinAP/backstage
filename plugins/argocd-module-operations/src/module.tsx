import { createFrontendModule } from '@backstage/frontend-plugin-api';
import argocd from '@backstage-community/plugin-argocd';
import { isArgocdConfigured } from '@backstage-community/plugin-argocd/legacy';
import { systemDeploymentTab } from '@internal/backstage-system-deployments-react';
import { Operations } from './Operations';

const pluginId = 'backstage-community-argocd';
export default createFrontendModule({
  pluginId,
  extensions: ['deployment-summary', 'deployment-lifecycle'].map(name =>
    systemDeploymentTab(
      argocd,
      `entity-content:${pluginId}/${name}`,
      isArgocdConfigured,
      content => <Operations>{content}</Operations>,
    ),
  ),
});

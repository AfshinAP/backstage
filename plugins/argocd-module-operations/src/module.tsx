import type { EntityContentBlueprint } from '@backstage/plugin-catalog-react/alpha';
import argocd from '@backstage-community/plugin-argocd';
import {
  createFrontendModule,
  coreExtensionData,
} from '@backstage/frontend-plugin-api';
import { Operations } from './Operations';

const pluginId = 'backstage-community-argocd';
// The community package widens its export to FrontendPlugin, hiding getExtension.
const tabs = argocd as typeof argocd & {
  getExtension(id: string): ReturnType<typeof EntityContentBlueprint.make>;
};
export default createFrontendModule({
  pluginId,
  extensions: ['deployment-summary', 'deployment-lifecycle'].map(name =>
    tabs.getExtension(`entity-content:${pluginId}/${name}`).override({
      *factory(originalFactory) {
        const content = originalFactory();
        for (const output of content) {
          if (output.id === coreExtensionData.reactElement.id) {
            yield coreExtensionData.reactElement(
              <Operations>
                {content.get(coreExtensionData.reactElement)}
              </Operations>,
            );
          } else yield output;
        }
      },
    }),
  ),
});

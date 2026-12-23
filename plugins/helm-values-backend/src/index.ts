/**
 * The helm-values backend plugin.
 *
 * @packageDocumentation
 */

import { createBackendFeatureLoader } from '@backstage/backend-plugin-api';
import { catalogModuleHelmValuesPermission } from './catalogModule';
import { helmValuesPlugin } from './plugin';

/** Installs the plugin and registers its permission with the catalog. */
export default createBackendFeatureLoader({
  loader() {
    return [helmValuesPlugin, catalogModuleHelmValuesPermission];
  },
});

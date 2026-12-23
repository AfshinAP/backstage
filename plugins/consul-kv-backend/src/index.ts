/**
 * The consul-kv backend plugin.
 *
 * @packageDocumentation
 */

import { createBackendFeatureLoader } from '@backstage/backend-plugin-api';
import { catalogModuleConsulKvPermissions } from './catalogModule';
import { consulKvPlugin } from './plugin';

/** Installs the plugin and registers its permissions with the catalog. */
export default createBackendFeatureLoader({
  loader() {
    return [consulKvPlugin, catalogModuleConsulKvPermissions];
  },
});

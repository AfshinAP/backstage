/**
 * The vault-kv backend plugin.
 *
 * @packageDocumentation
 */

import { createBackendFeatureLoader } from '@backstage/backend-plugin-api';
import { catalogModuleVaultKvPermissions } from './catalogModule';
import { vaultKvPlugin } from './plugin';

/** Installs the plugin and registers its permissions with the catalog. */
export default createBackendFeatureLoader({
  loader() {
    return [vaultKvPlugin, catalogModuleVaultKvPermissions];
  },
});

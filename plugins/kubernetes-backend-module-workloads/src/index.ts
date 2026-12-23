/**
 * The workloads module for the kubernetes backend plugin.
 *
 * @packageDocumentation
 */

import { createBackendFeatureLoader } from '@backstage/backend-plugin-api';
import { catalogModuleWorkloadsPermissions } from './catalogModule';
import { kubernetesModuleWorkloads } from './module';

/** Installs the module and registers its permissions with the catalog. */
export default createBackendFeatureLoader({
  loader() {
    return [kubernetesModuleWorkloads, catalogModuleWorkloadsPermissions];
  },
});

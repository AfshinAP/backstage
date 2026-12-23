/**
 * The gitlab-repo backend plugin.
 *
 * @packageDocumentation
 */

import { createBackendFeatureLoader } from '@backstage/backend-plugin-api';
import { catalogModuleGitlabRepoPermissions } from './catalogModule';
import { gitlabRepoPlugin } from './plugin';

/** Installs the plugin and registers its permissions with the catalog. */
export default createBackendFeatureLoader({
  loader() {
    return [gitlabRepoPlugin, catalogModuleGitlabRepoPermissions];
  },
});

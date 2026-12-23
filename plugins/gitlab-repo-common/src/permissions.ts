import { createPermission } from '@backstage/plugin-permission-common';

// All permissions use the catalog's resource type, so RBAC conditions such as
// IS_ENTITY_OWNER can be applied to them.
//
// They have no action on purpose. With one, a general RBAC policy such as
// `catalog-entity, update, allow` would include them, and so let everyone who
// can change catalog entities commit and merge. RBAC calls the missing action
// `use`.
const gitlabPermission = (name: string) =>
  createPermission({
    name: `gitlab-repo.entity.${name}`,
    attributes: {},
    resourceType: 'catalog-entity',
  });

/** Allows seeing the files, branches and merge requests of a System. */
export const gitlabRepoReadPermission = gitlabPermission('read');

/** Allows changing unprotected branches and opening merge requests. */
export const gitlabRepoUpdatePermission = gitlabPermission('update');

/** Allows merging merge requests. */
export const gitlabRepoMergePermission = gitlabPermission('merge');

export const gitlabRepoPermissions = [
  gitlabRepoReadPermission,
  gitlabRepoUpdatePermission,
  gitlabRepoMergePermission,
];

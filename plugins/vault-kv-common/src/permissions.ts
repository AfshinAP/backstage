import { createPermission } from '@backstage/plugin-permission-common';

// All permissions use the catalog's resource type, so RBAC conditions such as
// IS_ENTITY_OWNER can be applied to them.
//
// They have no action on purpose. With one, a general RBAC policy such as
// `catalog-entity, read, allow` would include them, and so give everyone who
// can see the catalog access to secrets. RBAC calls the missing action `use`.
const vaultPermission = (name: string) =>
  createPermission({
    name: `vault-kv.entity.${name}`,
    attributes: {},
    resourceType: 'catalog-entity',
  });

/** Allows seeing names of secrets, their keys and their history. */
export const vaultKvReadPermission = vaultPermission('read');

/** Allows seeing the values of secrets, including old versions. */
export const vaultKvRevealPermission = vaultPermission('reveal');

/** Allows adding secrets. */
export const vaultKvCreatePermission = vaultPermission('create');

/** Allows restoring old versions and, together with `reveal`, editing. */
export const vaultKvUpdatePermission = vaultPermission('update');

/** Allows deleting versions and bringing them back. */
export const vaultKvDeletePermission = vaultPermission('delete');

/** Allows removing versions, or secrets with their history, for good. */
export const vaultKvDestroyPermission = vaultPermission('destroy');

export const vaultKvPermissions = [
  vaultKvReadPermission,
  vaultKvRevealPermission,
  vaultKvCreatePermission,
  vaultKvUpdatePermission,
  vaultKvDeletePermission,
  vaultKvDestroyPermission,
];

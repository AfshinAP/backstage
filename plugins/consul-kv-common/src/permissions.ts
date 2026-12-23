import { createPermission } from '@backstage/plugin-permission-common';

// All permissions use the catalog's resource type, so RBAC conditions such as
// IS_ENTITY_OWNER can be applied to them.
//
// They have no action on purpose. With one, a general RBAC policy such as
// `catalog-entity, read, allow` would include them, and so give everyone who
// can see the catalog access to Consul. RBAC calls the missing action `use`.
const consulPermission = (name: string) =>
  createPermission({
    name: `consul-kv.entity.${name}`,
    attributes: {},
    resourceType: 'catalog-entity',
  });

/** Allows seeing the keys and values of a Component. */
export const consulKvReadPermission = consulPermission('read');

/** Allows adding keys and folders. */
export const consulKvCreatePermission = consulPermission('create');

/** Allows changing the value of existing keys. */
export const consulKvUpdatePermission = consulPermission('update');

/** Allows deleting keys, and folders with everything in them. */
export const consulKvDeletePermission = consulPermission('delete');

export const consulKvPermissions = [
  consulKvReadPermission,
  consulKvCreatePermission,
  consulKvUpdatePermission,
  consulKvDeletePermission,
];

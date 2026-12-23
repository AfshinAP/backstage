import { createPermission } from '@backstage/plugin-permission-common';

/**
 * Allows changing the configured Helm values of a System.
 *
 * It uses the catalog's resource type, so RBAC conditions such as
 * IS_ENTITY_OWNER can be applied to it.
 *
 * It has no action on purpose. With one, a general RBAC policy such as
 * `catalog-entity, update, allow` would include it. RBAC calls the missing
 * action `use`.
 */
export const helmValuesUpdatePermission = createPermission({
  name: 'helm-values.entity.update',
  attributes: {},
  resourceType: 'catalog-entity',
});

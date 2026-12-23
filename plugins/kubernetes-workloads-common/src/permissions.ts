import { createPermission } from '@backstage/plugin-permission-common';

// All permissions use the catalog's resource type, so RBAC conditions such as
// IS_ENTITY_OWNER can be applied to them.
//
// They have no action on purpose. With one, a general RBAC policy such as
// `catalog-entity, read, allow` would include them, and so give everyone who
// can see the catalog access to pods. RBAC calls the missing action `use`.
const workloadsPermission = (name: string) =>
  createPermission({
    name: `kubernetes-workloads.entity.${name}`,
    attributes: {},
    resourceType: 'catalog-entity',
  });

/** Allows seeing workloads and the status of their pods. */
export const workloadsReadPermission = workloadsPermission('read');

/** Allows replacing all pods of a workload with a rollout restart. */
export const workloadsRestartPermission = workloadsPermission('restart');

/** Allows opening a shell in a container, including access to its secrets. */
export const workloadsExecPermission = workloadsPermission('exec');

/** Allows reading what containers have written to their logs. */
export const workloadsLogsPermission = workloadsPermission('logs');

/**
 * Allows seeing the other objects of a Component, and all objects as YAML. The
 * values of Secrets are masked.
 */
export const workloadsObjectsPermission = workloadsPermission('objects');

/** Allows seeing the values of Secrets, together with `objects`. */
export const workloadsRevealPermission = workloadsPermission('reveal');

/** Allows kubectl and k9s in the namespace, to look at everything but Secrets. */
export const workloadsKubectlViewPermission =
  workloadsPermission('kubectl-view');

/**
 * Allows kubectl and k9s in the namespace, to change objects and open shells.
 * This includes the values of Secrets.
 */
export const workloadsKubectlEditPermission =
  workloadsPermission('kubectl-edit');

export const workloadsPermissions = [
  workloadsReadPermission,
  workloadsRestartPermission,
  workloadsExecPermission,
  workloadsLogsPermission,
  workloadsObjectsPermission,
  workloadsRevealPermission,
  workloadsKubectlViewPermission,
  workloadsKubectlEditPermission,
];

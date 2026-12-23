import { createPermission } from '@backstage/plugin-permission-common';

export type ArgoResource = {
  group?: string;
  kind: string;
  name: string;
  namespace?: string;
};

export type ArgoTarget = {
  instance: string;
  app: string;
  appNamespace?: string;
};

export const syncPermission = createPermission({
  name: 'argocd.application.sync',
  attributes: { action: 'update' },
});
export type Preview = {
  apply: ArgoResource[];
  prune: ArgoResource[];
  revisions: string[];
  busy: boolean;
};
export function resourceKey(r: ArgoResource) {
  return JSON.stringify([r.group ?? '', r.kind, r.namespace ?? '', r.name]);
}
export type SyncStatus = { phase: string; message?: string };

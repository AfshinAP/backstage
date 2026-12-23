import { ConflictError, InputError } from '@backstage/errors';
import {
  ArgoApplication,
  getOutOfSync,
  isMultiSource,
  hasAutoSync,
  SyncRequest,
} from '@internal/backstage-plugin-argocd-operations-node';
import {
  ArgoResource,
  Preview,
  resourceKey,
} from '@internal/backstage-plugin-argocd-operations-common';

export function preview(app: ArgoApplication): Preview {
  const status = app.status;
  const revisions = isMultiSource(app)
    ? status?.sync?.revisions
    : [status?.sync?.revision];
  if (
    !revisions?.length ||
    revisions.some(r => !r) ||
    revisions.length !== (app.spec.sources?.length || 1) ||
    status?.sync?.status === 'Unknown' ||
    status?.conditions?.some(c => c.type.endsWith('Error'))
  )
    throw new ConflictError(
      'Application comparison is incomplete. Refresh and retry.',
    );
  return {
    ...getOutOfSync(app),
    revisions: revisions as string[],
    busy:
      Boolean(app.operation) ||
      ['Running', 'Terminating'].includes(status?.operationState?.phase ?? ''),
  };
}

export function selection(
  app: ArgoApplication,
  revisions: string[],
  resources: ArgoResource[],
): SyncRequest {
  const current = preview(app);
  if (current.busy)
    throw new ConflictError('Another operation is in progress.');
  if (JSON.stringify(revisions) !== JSON.stringify(current.revisions))
    throw new ConflictError('Revision changed. Reopen Sync.');
  const keys = new Set(resources.map(resourceKey));
  if (!keys.size || keys.size !== resources.length)
    throw new InputError('Select one or more distinct resources.');
  const selected = current.apply.filter(r => keys.has(resourceKey(r)));
  if (selected.length !== keys.size)
    throw new ConflictError('Resources changed. Reopen Sync.');
  // Argo CD does not allow revision overrides on auto-sync applications.
  const request: SyncRequest = { resources: selected, dryRun: false };
  if (!hasAutoSync(app)) {
    if (isMultiSource(app)) {
      request.revisions = revisions;
      request.sourcePositions = revisions.map((_, i) => i + 1);
    } else {
      request.revision = revisions[0];
    }
  }
  return request;
}

import type { ArgoApplication, ArgoResource } from './types';

/** Reduces HTTPS, SSH and scp-style Git URLs to `host/path`. */
export function normalizeRepoUrl(url: string) {
  const match = url
    .trim()
    .match(/^(?:[a-z+]+:\/\/)?(?:[^@/]+@)?([^/:]+)(?::\d+(?=\/))?[/:]+(.+)$/i);
  if (!match) return url;
  const path = match[2].replace(/\/+$/, '').replace(/\.git$/i, '');
  return `${match[1]}/${path}`.toLowerCase();
}

/**
 * Finds the 1-based positions of the sources that read the changed project.
 *
 * The application name comes from a file in that project. This check stops the
 * file from pointing at an application that is deployed from somewhere else.
 */
export function getSourcePositions(
  app: ArgoApplication,
  options: { projectUrl: string; targetBranch: string },
): number[] {
  const name = app.metadata.name;
  const sources = getSources(app);
  const project = normalizeRepoUrl(options.projectUrl);
  const positions = sources.flatMap((source, i) =>
    normalizeRepoUrl(source.repoURL) === project ? [i + 1] : [],
  );
  if (!positions.length) {
    throw new Error(
      `ArgoCD application ${name} is not deployed from ${options.projectUrl}`,
    );
  }
  for (const position of positions) {
    const tracked = sources[position - 1].targetRevision || 'HEAD';
    const allowed = [
      'HEAD',
      options.targetBranch,
      `refs/heads/${options.targetBranch}`,
    ];
    if (!allowed.includes(tracked)) {
      throw new Error(
        `ArgoCD application ${name} follows '${tracked}', not '${options.targetBranch}'`,
      );
    }
  }
  return positions;
}

function getSources(app: ArgoApplication) {
  if (app.spec.sources?.length) return app.spec.sources;
  return app.spec.source ? [app.spec.source] : [];
}

export function isMultiSource(app: ArgoApplication) {
  return Boolean(app.spec.sources?.length);
}

export function hasAutoSync(app: ArgoApplication) {
  const automated = app.spec.syncPolicy?.automated;
  return Boolean(automated) && automated?.enabled !== false;
}

/** True when ArgoCD has compared the cluster with the given commit. */
export function isComparedTo(
  app: ArgoApplication,
  positions: number[],
  commit: string,
) {
  const sync = app.status?.sync;
  if (!isMultiSource(app)) return sync?.revision === commit;
  return positions.every(p => sync?.revisions?.[p - 1] === commit);
}

/** Splits out-of-sync resources into those to apply and those to delete. */
export function getOutOfSync(app: ArgoApplication) {
  const outOfSync = (app.status?.resources ?? []).filter(
    resource => resource.status === 'OutOfSync' && !resource.hook,
  );
  const pick = ({ group, kind, name, namespace }: ArgoResource) => ({
    group,
    kind,
    name,
    namespace,
  });
  return {
    apply: outOfSync.filter(r => !r.requiresPruning).map(pick),
    prune: outOfSync.filter(r => r.requiresPruning).map(pick),
  };
}

export function formatResource(resource: ArgoResource) {
  const namespace = resource.namespace ? `${resource.namespace}/` : '';
  return `${resource.kind} ${namespace}${resource.name}`;
}

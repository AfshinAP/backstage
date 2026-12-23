import { parseEntityRef, stringifyEntityRef } from '@backstage/catalog-model';
import { type Config, readDurationFromConfig } from '@backstage/config';
import { durationToMilliseconds, type HumanDuration } from '@backstage/types';
import type { ObjectType } from '@internal/backstage-plugin-kubernetes-workloads-common';

const DEFAULT_OBJECT_TYPES: ObjectType[] = [
  { apiVersion: 'v1', plural: 'services' },
  { apiVersion: 'networking.k8s.io/v1', plural: 'ingresses' },
  { apiVersion: 'networking.k8s.io/v1', plural: 'networkpolicies' },
  { apiVersion: 'v1', plural: 'configmaps' },
  { apiVersion: 'v1', plural: 'secrets' },
  { apiVersion: 'v1', plural: 'persistentvolumeclaims' },
  { apiVersion: 'v1', plural: 'serviceaccounts' },
  { apiVersion: 'batch/v1', plural: 'jobs' },
  { apiVersion: 'batch/v1', plural: 'cronjobs' },
  { apiVersion: 'autoscaling/v2', plural: 'horizontalpodautoscalers' },
  { apiVersion: 'policy/v1', plural: 'poddisruptionbudgets' },
  { apiVersion: 'apps/v1', plural: 'replicasets' },
];

export type CliConfig = {
  namespace: string;
  image: string;
  clusters?: string[];
  maxSessionsPerUser: number;
};

export type WorkloadsConfig = {
  /** Undefined if kubectl and k9s are not set up. */
  cli?: CliConfig;
  allowedNamespaces: {
    namespace: string;
    cluster?: string;
    owners: string[];
  }[];
  objectTypes: ObjectType[];
  idleTimeoutMs: number;
  maxDurationMs: number;
};

export function readWorkloadsConfig(rootConfig: Config): WorkloadsConfig {
  const config = rootConfig.getOptionalConfig('kubernetesWorkloads');
  const duration = (key: string, fallback: HumanDuration) =>
    durationToMilliseconds(
      config?.has(key) ? readDurationFromConfig(config, { key }) : fallback,
    );
  const cli = config?.getOptionalConfig('cli');
  return {
    cli: cli && {
      namespace: cli.getOptionalString('namespace') ?? 'backstage-terminals',
      image: cli.getOptionalString('image') ?? 'derailed/k9s:v0.60.0',
      clusters: cli.getOptionalStringArray('clusters'),
      maxSessionsPerUser: cli.getOptionalNumber('maxSessionsPerUser') ?? 2,
    },
    objectTypes:
      config?.getOptionalConfigArray('objectTypes')?.map(entry => ({
        apiVersion: entry.getString('apiVersion'),
        plural: entry.getString('plural'),
      })) ?? DEFAULT_OBJECT_TYPES,
    idleTimeoutMs: duration('terminal.idleTimeout', { minutes: 15 }),
    maxDurationMs: duration('terminal.maxDuration', { minutes: 60 }),
    allowedNamespaces: (
      config?.getOptionalConfigArray('allowedNamespaces') ?? []
    ).map(entry => ({
      namespace: entry.getString('namespace'),
      cluster: entry.getOptionalString('cluster'),
      owners: entry.getStringArray('owners').map(owner =>
        stringifyEntityRef(
          parseEntityRef(owner, {
            defaultKind: 'Group',
            defaultNamespace: 'default',
          }),
        ),
      ),
    })),
  };
}

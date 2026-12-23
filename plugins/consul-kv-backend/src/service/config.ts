import { parseEntityRef, stringifyEntityRef } from '@backstage/catalog-model';
import type { Config } from '@backstage/config';
import { InputError } from '@backstage/errors';
import { validateKey } from '@internal/backstage-plugin-consul-kv-common';

export type ConsulConfig = {
  url: string;
  token?: string;
  datacenter?: string;
  namespace?: string;
  partition?: string;
  allowedPrefixes: { prefix: string; owners: string[] }[];
};

export function readConsulConfig(root: Config): ConsulConfig | undefined {
  const config = root.getOptionalConfig('consul');
  if (!config) return undefined;
  return {
    url: config.getString('url').replace(/\/+$/, ''),
    token: config.getOptionalString('token'),
    datacenter: config.getOptionalString('datacenter'),
    namespace: config.getOptionalString('namespace'),
    partition: config.getOptionalString('partition'),
    allowedPrefixes: (
      config.getOptionalConfigArray('allowedPrefixes') ?? []
    ).map(entry => ({
      prefix: toFolder(
        entry.getString('prefix'),
        'consul.allowedPrefixes in app-config',
      ),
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

/**
 * Checks a folder and adds the trailing slash, so that `apps/pay` cannot match
 * `apps/payments`.
 */
export function toFolder(path: string, source: string): string {
  const folder = path.endsWith('/') ? path : `${path}/`;
  const problem = validateKey(folder);
  if (problem)
    throw new InputError(`Invalid folder '${path}' in ${source}: ${problem}`);
  return folder;
}

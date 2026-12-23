import { parseEntityRef, stringifyEntityRef } from '@backstage/catalog-model';
import type { Config } from '@backstage/config';
import { InputError } from '@backstage/errors';
import { validatePath } from '@internal/backstage-plugin-vault-kv-common';

export type VaultConfig = {
  url: string;
  token: string;
  namespace?: string;
  secretEngine: string;
  allowedPaths: { engine: string; path: string; owners: string[] }[];
};

/** Returns undefined if Vault is not set up, which must not stop Backstage. */
export function readVaultConfig(root: Config): VaultConfig | undefined {
  const config = root.getOptionalConfig('vault');
  const url = config?.getOptionalString('url');
  const token = config?.getOptionalString('token');
  if (!config || !url || !token) return undefined;

  const source = 'vault in app-config';
  const secretEngine = toEngine(
    config.getOptionalString('secretEngine') ?? 'secret',
    source,
  );
  return {
    url: url.replace(/\/+$/, ''),
    token,
    namespace: config.getOptionalString('namespace'),
    secretEngine,
    allowedPaths: (config.getOptionalConfigArray('allowedPaths') ?? []).map(
      entry => ({
        engine: toEngine(
          entry.getOptionalString('engine') ?? secretEngine,
          source,
        ),
        path: toFolder(entry.getString('path'), source),
        owners: entry.getStringArray('owners').map(owner =>
          stringifyEntityRef(
            parseEntityRef(owner, {
              defaultKind: 'Group',
              defaultNamespace: 'default',
            }),
          ),
        ),
      }),
    ),
  };
}

/**
 * Checks a folder and adds the trailing slash, so that `apps/pay` cannot match
 * `apps/payments`.
 */
export function toFolder(path: string, source: string): string {
  const folder = path.endsWith('/') ? path : `${path}/`;
  const problem = validatePath(folder);
  if (problem) {
    throw new InputError(`Invalid folder '${path}' in ${source}: ${problem}`);
  }
  return folder;
}

/** Checks the path of a secret engine and removes the trailing slash. */
export function toEngine(engine: string, source: string): string {
  const problem = validatePath(engine);
  if (problem) {
    throw new InputError(
      `Invalid secret engine '${engine}' in ${source}: ${problem}`,
    );
  }
  return engine.replace(/\/$/, '');
}

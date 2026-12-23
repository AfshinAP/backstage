import type {
  AuthService,
  DiscoveryService,
} from '@backstage/backend-plugin-api';
import { parseEntityRef } from '@backstage/catalog-model';
import { ResponseError } from '@backstage/errors';
import type { ActionContext } from '@backstage/plugin-scaffolder-node';
import type {
  SecretChange,
  SecretData,
  SecretDetails,
  VaultComponent,
} from '@internal/backstage-plugin-vault-kv-common';

export type BackendOptions = { auth: AuthService; discovery: DiscoveryService };

type Context = Pick<
  ActionContext<any, any, any>,
  'getInitiatorCredentials' | 'signal'
>;

/**
 * Calls the vault-kv backend as the user who started the task, so that their
 * access is checked again for every request.
 */
export function createBackendClient(options: BackendOptions, ctx: Context) {
  const send = async (
    entityRef: string,
    path: string,
    init: { method?: string; body?: object } = {},
  ): Promise<Response> => {
    const { token } = await options.auth.getPluginRequestToken({
      onBehalfOf: await ctx.getInitiatorCredentials(),
      targetPluginId: 'vault-kv',
    });
    const { kind, namespace, name } = parseEntityRef(entityRef);
    const collection = kind === 'system' ? 'systems' : 'components';
    const baseUrl = await options.discovery.getBaseUrl('vault-kv');
    const response = await fetch(
      `${baseUrl}/${collection}/${encodeURIComponent(
        namespace,
      )}/${encodeURIComponent(name)}${path}`,
      {
        method: init.method ?? 'GET',
        headers: {
          Authorization: `Bearer ${token}`,
          ...(init.body && { 'Content-Type': 'application/json' }),
        },
        body: init.body && JSON.stringify(init.body),
        signal: ctx.signal,
      },
    );
    if (!response.ok) throw (await ResponseError.fromResponse(response)).cause;
    return response;
  };

  return {
    async listComponents(systemRef: string): Promise<VaultComponent[]> {
      const response = await send(systemRef, '/components');
      return (await response.json()).items;
    },

    /** Returns undefined if the secret does not exist. */
    async getSecret(
      component: string,
      path: string,
    ): Promise<SecretDetails | undefined> {
      const query = new URLSearchParams({ path });
      try {
        return await (await send(component, `/secret?${query}`)).json();
      } catch (error) {
        if ((error as Error).name === 'NotFoundError') return undefined;
        throw error;
      }
    },

    /** The values of the current version. Recorded in the audit log. */
    async getData(
      component: string,
      { path, currentVersion, versions }: SecretDetails,
    ): Promise<SecretData> {
      // A deleted version has no values that could be compared.
      const isAvailable = versions.some(
        ({ version, state }) =>
          version === currentVersion && state === 'available',
      );
      if (!isAvailable) return {};
      const query = new URLSearchParams({
        path,
        version: String(currentVersion),
      });
      return (await (await send(component, `/value?${query}`)).json()).data;
    },

    /** Fails if the secret was changed since the user has seen it. */
    async write(change: SecretChange, data: SecretData): Promise<void> {
      const { component, path, action, currentVersion } = change;
      await send(component, '/secret', {
        method: action === 'create' ? 'POST' : 'PUT',
        body: { path, data, ...(action === 'update' && { currentVersion }) },
      });
    },
  };
}

import type {
  AuthService,
  DiscoveryService,
} from '@backstage/backend-plugin-api';
import { parseEntityRef } from '@backstage/catalog-model';
import { ResponseError } from '@backstage/errors';
import type { ActionContext } from '@backstage/plugin-scaffolder-node';
import type {
  KvChange,
  KvComponent,
  KvValue,
} from '@internal/backstage-plugin-consul-kv-common';

export type BackendOptions = { auth: AuthService; discovery: DiscoveryService };

type Context = Pick<
  ActionContext<any, any, any>,
  'getInitiatorCredentials' | 'signal'
>;

/**
 * Calls the consul-kv backend as the user who started the task, so that their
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
      targetPluginId: 'consul-kv',
    });
    const { kind, namespace, name } = parseEntityRef(entityRef);
    const collection = kind === 'system' ? 'systems' : 'components';
    const baseUrl = await options.discovery.getBaseUrl('consul-kv');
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
    async listComponents(systemRef: string): Promise<KvComponent[]> {
      const response = await send(systemRef, '/components');
      return (await response.json()).items;
    },

    /** Returns undefined if the key does not exist. */
    async getValue(
      component: string,
      key: string,
    ): Promise<KvValue | undefined> {
      const query = new URLSearchParams({ key });
      try {
        return await (await send(component, `/value?${query}`)).json();
      } catch (error) {
        if ((error as Error).name === 'NotFoundError') return undefined;
        throw error;
      }
    },

    /** Fails if the key was changed since the user has seen it. */
    async write(change: KvChange): Promise<void> {
      const { component, key, action, modifyIndex, value } = change;
      await send(component, '/value', {
        method: action === 'create' ? 'POST' : 'PUT',
        body: { key, value, ...(action === 'update' && { modifyIndex }) },
      });
    },
  };
}

import type { LoggerService } from '@backstage/backend-plugin-api';
import type { Config } from '@backstage/config';
import { InputError } from '@backstage/errors';
import {
  ArgoCDService,
  buildArgoUrl,
  getInstanceByName,
} from '@backstage-community/plugin-argocd-node';
import type { ArgoApplication, ArgoResource, ArgoTarget } from './types';

export type SyncRequest = {
  dryRun: boolean;
  infos?: { name: string; value: string }[];
  resources: ArgoResource[];
  revision?: string;
  revisions?: string[];
  sourcePositions?: number[];
};

/**
 * Adds the sync call that the community ArgoCD plugin does not have. It uses
 * the same `argocd` configuration as that plugin.
 */
export class ArgoCdClient {
  static fromConfig(config: Config, logger: LoggerService) {
    return new ArgoCdClient(config, logger);
  }

  private constructor(
    private readonly config: Config,
    private readonly logger: LoggerService,
  ) {}

  getAppUrl(target: ArgoTarget) {
    const path = [target.appNamespace, target.app].filter(Boolean).join('/');
    return `${this.getInstance(target.instance).url}/applications/${path}`;
  }

  async getApp(
    target: ArgoTarget,
    options: { refresh?: boolean; signal?: AbortSignal } = {},
  ): Promise<ArgoApplication> {
    return this.request(target, '', {
      refresh: options.refresh,
      signal: options.signal,
    });
  }

  async sync(target: ArgoTarget, request: SyncRequest, signal?: AbortSignal) {
    // ArgoCD syncs the whole application when no resources are given.
    if (!request.resources.length) {
      throw new Error('Refusing to sync without a list of resources');
    }
    await this.request(target, '/sync', {
      signal,
      body: {
        name: target.app,
        appNamespace: target.appNamespace,
        prune: false,
        ...request,
      },
    });
  }

  private getInstance(name: string) {
    if (!this.config.has('argocd.appLocatorMethods')) {
      throw new InputError('No ArgoCD instances are configured');
    }
    const instances = new ArgoCDService(
      this.config,
      this.logger,
    ).getArgoInstances();
    const instance = getInstanceByName({ instances, instanceName: name });
    if (!instance) {
      throw new InputError(`ArgoCD instance '${name}' is not configured`);
    }
    return instance;
  }

  private async getToken(name: string, signal?: AbortSignal) {
    const instance = this.getInstance(name);
    if (instance.token) return instance.token;
    const username =
      instance.username ?? this.config.getOptionalString('argocd.username');
    const password =
      instance.password ?? this.config.getOptionalString('argocd.password');
    if (!username || !password) {
      throw new InputError(`ArgoCD instance '${name}' has no credentials`);
    }
    const response = await fetch(buildArgoUrl(instance.url, 'session'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username, password }),
      signal,
    });
    if (!response.ok) {
      throw new Error(
        `Could not sign in to ArgoCD instance '${name}' (${response.status})`,
      );
    }
    return (await response.json()).token as string;
  }

  private async request(
    target: ArgoTarget,
    path: string,
    options: { refresh?: boolean; body?: object; signal?: AbortSignal },
  ) {
    const url = buildArgoUrl(
      this.getInstance(target.instance).url,
      `applications/${encodeURIComponent(target.app)}${path}`,
      {
        appNamespace: target.appNamespace ?? '',
        refresh: options.refresh ? 'normal' : '',
      },
    );
    const token = await this.getToken(target.instance, options.signal);
    const response = await fetch(url, {
      method: options.body ? 'POST' : 'GET',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: options.body && JSON.stringify(options.body),
      signal: options.signal,
    });
    if (!response.ok) {
      // ArgoCD explains refusals, such as sync windows, in the body.
      const body = await response.json().catch(() => undefined);
      throw new Error(
        `ArgoCD answered ${response.status} for ${target.app}: ${
          body?.message ?? response.statusText
        }`,
      );
    }
    return response.json();
  }
}

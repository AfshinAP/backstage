import { parseEntityRef } from '@backstage/catalog-model';
import { ResponseError } from '@backstage/errors';
import {
  createApiRef,
  type DiscoveryApi,
  type FetchApi,
} from '@backstage/frontend-plugin-api';
import type {
  HelmValueChange,
  HelmValuesRenderResponse,
  HelmValuesResponse,
  HelmValuesSystem,
} from '@internal/backstage-plugin-helm-values-common';
import type { ChangeDiff } from '@internal/backstage-plugin-scaffolder-approvals-common';

export type HelmValuesApi = {
  /** Lists the Systems whose values the signed-in user may change. */
  listSystems(): Promise<HelmValuesSystem[]>;
  getValues(systemRef: string): Promise<HelmValuesResponse>;
  /** What the changes do to the files, without changing them. */
  getDiffs(
    systemRef: string,
    changes: HelmValueChange[],
  ): Promise<ChangeDiff[]>;
};

export const helmValuesApiRef = createApiRef<HelmValuesApi>({
  id: 'plugin.helm-values.api',
});

export class HelmValuesClient implements HelmValuesApi {
  constructor(
    private readonly options: {
      discoveryApi: DiscoveryApi;
      fetchApi: FetchApi;
    },
  ) {}

  async listSystems(): Promise<HelmValuesSystem[]> {
    return (await this.send('systems')).items;
  }

  async getValues(systemRef: string): Promise<HelmValuesResponse> {
    const { namespace, name } = parseEntityRef(systemRef);
    return this.send(
      `systems/${encodeURIComponent(namespace)}/${encodeURIComponent(
        name,
      )}/values`,
    );
  }

  async getDiffs(
    systemRef: string,
    changes: HelmValueChange[],
  ): Promise<ChangeDiff[]> {
    const { namespace, name } = parseEntityRef(systemRef);
    const rendered: HelmValuesRenderResponse = await this.send(
      `systems/${encodeURIComponent(namespace)}/${encodeURIComponent(
        name,
      )}/render`,
      { changes },
    );
    return rendered.diffs;
  }

  private async send(path: string, body?: object) {
    const baseUrl = await this.options.discoveryApi.getBaseUrl('helm-values');
    const response = await this.options.fetchApi.fetch(
      `${baseUrl}/${path}`,
      body && {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      },
    );
    if (!response.ok) throw (await ResponseError.fromResponse(response)).cause;
    return response.json();
  }
}

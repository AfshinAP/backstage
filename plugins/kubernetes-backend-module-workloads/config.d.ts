import type { HumanDuration } from '@backstage/types';

export interface Config {
  kubernetesWorkloads?: {
    /**
     * The namespaces that Components may use. Without an entry here, the
     * Kubernetes annotations of a Component have no effect.
     */
    allowedNamespaces?: Array<{
      namespace: string;
      /** Name of the cluster. Defaults to all clusters. */
      cluster?: string;
      /** Entity refs of the owners whose Components may use the namespace. */
      owners: string[];
    }>;
    /**
     * The types under "Other objects". Replaces the default list. The service
     * account of Backstage needs `get` and `list` on them.
     */
    objectTypes?: Array<{
      /** For example `v1` or `networking.k8s.io/v1`. */
      apiVersion: string;
      /** For example `ingresses`. */
      plural: string;
    }>;
    terminal?: {
      /** Ends terminals in which nothing is typed. Defaults to 15 minutes. */
      idleTimeout?: HumanDuration | string;
      /** Ends terminals and live logs after this time. Defaults to 60 minutes. */
      maxDuration?: HumanDuration | string;
    };
    /**
     * Terminals with kubectl and k9s, which run in their own pods. They are only
     * available with this section, and need a namespace that is set up for them.
     */
    cli?: {
      /** Where the pods run. Defaults to `backstage-terminals`. */
      namespace?: string;
      /** Has to contain a shell, kubectl and k9s. */
      image?: string;
      /** Names of the clusters that are set up. Defaults to all clusters. */
      clusters?: string[];
      /** Defaults to 2. */
      maxSessionsPerUser?: number;
    };
  };
}

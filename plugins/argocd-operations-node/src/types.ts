import type {
  ArgoResource,
  ArgoTarget,
} from '@internal/backstage-plugin-argocd-operations-common';

export type {
  ArgoResource,
  ArgoTarget,
} from '@internal/backstage-plugin-argocd-operations-common';
import type { Application } from '@backstage-community/plugin-argocd-common';

/** Fields of the ArgoCD API that the community types leave out. */
export type ArgoApplication = Omit<Application, 'spec' | 'status'> & {
  spec: Omit<Application['spec'], 'syncPolicy' | 'source'> & {
    source?: Application['spec']['source'];
    syncPolicy?: { automated?: { enabled?: boolean } | null };
  };
  status?: Partial<Omit<Application['status'], 'resources'>> & {
    resources?: ArgoResourceStatus[];
    conditions?: Array<{ type: string; message: string }>;
  };
};

export type ArgoResourceStatus = ArgoResource & {
  status?: string;
  hook?: boolean;
  requiresPruning?: boolean;
};

/** What a dry run checked, and therefore what a sync is allowed to apply. */
export type ArgoPlan = ArgoTarget & { resources: ArgoResource[] };

import { createApp } from '@backstage/frontend-defaults';
import catalogPlugin from '@backstage/plugin-catalog/alpha';
import argocdPlugin, {
  argocdTranslationsModule,
} from '@backstage-community/plugin-argocd';
import argoOperations from '@internal/backstage-plugin-argocd-module-operations';
import rbacPlugin from '@backstage-community/plugin-rbac';
import consulKvPlugin from '@internal/backstage-plugin-consul-kv';
import gitlabRepoPlugin from '@internal/backstage-plugin-gitlab-repo';
import helmValuesPlugin from '@internal/backstage-plugin-helm-values';
import kubernetesWorkloadsModule from '@internal/backstage-plugin-kubernetes-workloads';
import scaffolderApprovalsPlugin from '@internal/backstage-plugin-scaffolder-approvals';
import vaultKvPlugin from '@internal/backstage-plugin-vault-kv';

import { navModule } from './modules/nav';
import { homeModule } from './modules/home';
import { keycloakModule } from './modules/keycloak';
import { systemTopology } from './modules/systemTopology';

export default createApp({
  features: [
    catalogPlugin,
    navModule,
    homeModule,
    keycloakModule,
    rbacPlugin,
    argocdPlugin,
    argoOperations,
    argocdTranslationsModule,
    helmValuesPlugin,
    gitlabRepoPlugin,
    consulKvPlugin,
    kubernetesWorkloadsModule,
    systemTopology,
    vaultKvPlugin,
    scaffolderApprovalsPlugin,
  ],
});

/*
 * Hi!
 *
 * Note that this is an EXAMPLE Backstage backend. Please check the README.
 *
 * Happy hacking!
 */

import { createBackend } from '@backstage/backend-defaults';

const backend = createBackend();

backend.add(
  import('@backstage-community/plugin-catalog-backend-module-keycloak'),
);

backend.add(
  import('@backstage-community/plugin-auth-backend-module-keycloak-provider'),
);

backend.add(import('@backstage-community/plugin-rbac-backend'));

backend.add(import('@backstage/plugin-app-backend'));
backend.add(import('@backstage/plugin-proxy-backend'));

// scaffolder plugin
backend.add(import('@backstage/plugin-scaffolder-backend'));
backend.add(import('@backstage/plugin-scaffolder-backend-module-github'));
backend.add(import('@backstage/plugin-scaffolder-backend-module-gitlab'));
backend.add(
  import('@backstage/plugin-scaffolder-backend-module-notifications'),
);

// techdocs plugin
backend.add(import('@backstage/plugin-techdocs-backend'));

// auth plugin
backend.add(import('@backstage/plugin-auth-backend'));
// See https://backstage.io/docs/backend-system/building-backends/migrating#the-auth-plugin
backend.add(import('@backstage/plugin-auth-backend-module-guest-provider'));
// See https://backstage.io/docs/auth/guest/provider

// catalog plugin
backend.add(import('@backstage/plugin-catalog-backend'));
backend.add(
  import('@backstage/plugin-catalog-backend-module-scaffolder-entity-model'),
);

// See https://backstage.io/docs/features/software-catalog/configuration#subscribing-to-catalog-errors
backend.add(import('@backstage/plugin-catalog-backend-module-logs'));

// permission plugin
backend.add(import('@backstage/plugin-permission-backend'));
// See https://backstage.io/docs/permissions/getting-started for how to create your own permission policy
// backend.add(
//   import('@backstage/plugin-permission-backend-module-allow-all-policy'),
// );

// search plugin
backend.add(import('@backstage/plugin-search-backend'));

// search engine
// See https://backstage.io/docs/features/search/search-engines
backend.add(import('@backstage/plugin-search-backend-module-pg'));

// search collators
backend.add(import('@backstage/plugin-search-backend-module-catalog'));
backend.add(import('@backstage/plugin-search-backend-module-techdocs'));

// kubernetes plugin
backend.add(import('@backstage/plugin-kubernetes-backend'));
// Kubernetes tab on Component and System pages: restart workloads, open shells
backend.add(
  import('@internal/backstage-plugin-kubernetes-backend-module-workloads'),
);

// user settings plugin
backend.add(import('@backstage/plugin-user-settings-backend'));

// notifications and signals plugins
backend.add(import('@backstage/plugin-notifications-backend'));
backend.add(import('@backstage/plugin-signals-backend'));

// mcp actions plugin
backend.add(import('@backstage/plugin-mcp-actions-backend'));

// argocd plugin
backend.add(
  import('@internal/backstage-plugin-argocd-backend-module-operations'),
);
backend.add(import('@backstage-community/plugin-argocd-backend'));

// GitLab tab on System pages: Web IDE and merge requests
backend.add(import('@internal/backstage-plugin-gitlab-repo-backend'));

// Consul tab on Component pages: KV config
backend.add(import('@internal/backstage-plugin-consul-kv-backend'));

// Vault tab on Component pages: secrets and their history
backend.add(import('@internal/backstage-plugin-vault-kv-backend'));

// helm values plugin and the scaffolder actions of its template
backend.add(import('@internal/backstage-plugin-helm-values-backend'));
backend.add(
  import('@internal/backstage-plugin-scaffolder-backend-module-helm-values'),
);
backend.add(
  import('@internal/backstage-plugin-scaffolder-backend-module-argocd'),
);
backend.add(
  import('@internal/backstage-plugin-scaffolder-backend-module-consul-kv'),
);
backend.add(
  import('@internal/backstage-plugin-scaffolder-backend-module-vault-kv'),
);

// Approvals page, and the approval:wait action that templates wait with
backend.add(import('@internal/backstage-plugin-scaffolder-approvals-backend'));
backend.add(
  import('@internal/backstage-plugin-scaffolder-backend-module-approvals'),
);

backend.start();

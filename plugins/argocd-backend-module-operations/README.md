# Argo CD operations

The frontend and backend modules extend `backstage-community-argocd`. They share the existing `argocd.appLocatorMethods` configuration and the Node client used by the Helm values scaffolder actions.

## Access

Open **Deployment Summary** or **Deployment Lifecycle** on a System. The
deployment source selector lists the System and its member Components that
have Argo CD annotations. Viewing and syncing use the selected entity.

The backend resolves the entity with the signed-in user's credentials and matches applications by `argocd/app-name` or `argocd/app-selector`. The instance, project and application namespace annotations restrict the matches. Users select one matched application at a time.

- Refresh requires catalog read access and `argocd.view.read`.
- Preview, sync and operation status additionally require `argocd.application.sync` (update).
- The repository grants `role:default/argocd-sync` to `group:default/platform-admins`. This role grants catalog read and manual sync across matching entities. Assign it only to trusted operators. Manual sync applies the current Git state directly and does not run the Helm values approval workflow.
- Argo CD credentials stay on the backend. The account needs application get and sync access in Argo CD.

## Behavior

Refresh requests a normal comparison. Sync checks the current revisions and the selected resource identities again before submitting. Select all includes all eligible changes, including rows hidden by a filter. Pruning and hooks are excluded. As with other Argo CD selective syncs, there is no rollback history. Auto-sync applications use their configured target revision because Argo CD disallows revision overrides.

The submission audit event records acceptance or rejection. The tab polls for the operation ID for up to three minutes. A separate result event records the terminal phase when observed. Leaving the tab stops polling and does not cancel the deployment. Check Argo CD if the result is unavailable.

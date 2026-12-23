# helm-values

Lets users change approved Helm values of the systems they own, through the
`helm-values-change` software template.

The same template can change Consul keys and Vault secrets of the system's
components. Each part is optional. See the READMEs of
[consul-kv](../consul-kv-backend/README.md#software-templates) and
[vault-kv](../vault-kv-backend/README.md#software-templates). The changes are
written after the ArgoCD dry run and before the sync, with the sign-in of the
user. If that expires while the task waits for the merge, they fail and ArgoCD is
not synced.

## Set up a system

1. Annotate the System in the catalog:

   ```yaml
   metadata:
     annotations:
       helm-values/config-url: https://gitlab.example.com/team/app/-/blob/main/.backstage/helm-values.yaml
   ```

2. Add that file to the GitLab project. See
   [the example](../../examples/helm-values-change/helm-values.example.yaml).
3. Turn off auto-sync for the ArgoCD applications in the file. Otherwise ArgoCD
   can apply a change before the dry run.

## Access

A user sees a system when they have both `catalog.entity.read` and
`helm-values.entity.update` on it. Both accept catalog conditions such as
`IS_ENTITY_OWNER`. See [the example policies](../../rbac).

**In RBAC policies, the action of `helm-values.entity.update` is `use`**, not
`update`. With that, a general policy such as `catalog-entity, update, allow`
would also allow changing Helm values.

The backend checks access and the list of editable keys again when the template
runs, so the form cannot be bypassed.

## Packages

| Package                                 | Purpose                                                                  |
| --------------------------------------- | ------------------------------------------------------------------------ |
| `helm-values-common`                    | Permission, types and the schema of the config file                      |
| `helm-values-backend`                   | Lists systems, reads values and renders changes                          |
| `helm-values`                           | `AccessibleSystemPicker` and `HelmValuesEditor` form fields              |
| `scaffolder-backend-module-helm-values` | `helm-values:audit`, `helm-values:prepare`, `gitlab:merge-request:merge` |
| `scaffolder-backend-module-argocd`      | `argocd:dry-run`, `argocd:sync`                                          |

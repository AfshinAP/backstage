# kubernetes-backend-module-workloads

Extends the core Kubernetes plugin with a **Kubernetes** tab on Components and
Systems. Users see the pods of their Deployments, StatefulSets and DaemonSets,
restart them, read logs, and open a terminal in a pod. They also see the other
objects of a Component, such as Services and ConfigMaps, and all objects as YAML.
The tab itself has no editing. If set up, users also get terminals with `kubectl`
and `k9s`, limited to their namespaces. A System shows the workloads of all
its Components.

Platform admins can open **Topology** on a System and select the System itself
or one of its member Components with a Kubernetes ID or label selector.
The graph shows workloads for that deployment source. The app discovers the community Topology
plugin from its frontend dependencies. It reads through the core Kubernetes
backend using `kubernetes.clusters.read` and `kubernetes.resources.read`.
These permissions apply across entities. The ownership-scoped operator role
continues to use the **Kubernetes** tab.

The core plugin provides the clusters, their credentials and the reading of
workloads. Its own tab is replaced, because its logs, terminal and pod deletion
need `kubernetes.proxy`. That permission opens everything that Backstage's
service account can do, for all entities. **Do not grant `kubernetes.proxy`**:
it bypasses the permissions below.

## Set up a component

1. Annotate the Component:

   ```yaml
   metadata:
     annotations:
       backstage.io/kubernetes-id: payments-web
       backstage.io/kubernetes-namespace: payments-prod
   ```

   Instead of the ID, `backstage.io/kubernetes-label-selector: app=payments-web`
   also works.

2. Add the label `backstage.io/kubernetes-id: payments-web` to the workload
   **and** to its pod template, so that its ReplicaSets and pods have it too. Add
   it to the Services, ConfigMaps and other objects that the tab should show.

3. Allow the owner of the Component to use the namespace in `app-config.yaml`.
   Otherwise a team could reach the pods of another team by changing its
   annotations:

   ```yaml
   kubernetesWorkloads:
     allowedNamespaces:
       - namespace: payments-prod
         cluster: production # Optional, all clusters by default
         owners: [group:default/payments]
     terminal: # Optional, with the defaults
       idleTimeout: { minutes: 15 }
       maxDuration: { minutes: 60 }
   ```

   Restart the backend after a change. Components of different owners that share
   a namespace are only separated by labels, which a team can change. Use one
   namespace for each owner.

4. Give the owners a role with the permissions below. In
   [the example policies](../../rbac), add the group to
   `role:default/kubernetes-workloads-operators`.

## Connect a cluster

See the [core documentation](https://backstage.io/docs/features/kubernetes/configuration).
The cluster needs credentials that belong to Backstage, such as
`authProvider: serviceAccount`. Providers that use the credentials of each user,
such as `oidc`, are not supported.

Keep `objectTypes` as in `app-config.yaml`. Then the service account only needs
this role, bound with a RoleBinding in each allowed namespace:

```yaml
apiVersion: rbac.authorization.k8s.io/v1
kind: ClusterRole
metadata:
  name: backstage-workloads
rules:
  - apiGroups: ['']
    resources: [pods]
    verbs: [get, list]
  - apiGroups: [apps]
    resources: [deployments, replicasets, statefulsets, daemonsets]
    verbs: [get, list]
  - apiGroups: [apps]
    resources: [deployments, statefulsets, daemonsets]
    verbs: [patch]
  - apiGroups: ['']
    resources: [pods/exec]
    verbs: [get, create]
  - apiGroups: ['']
    resources: [pods/log]
    verbs: [get]
  # The types under "Other objects"
  - apiGroups: ['']
    resources: [services, configmaps, persistentvolumeclaims, serviceaccounts]
    verbs: [get, list]
  - apiGroups: [networking.k8s.io]
    resources: [ingresses, networkpolicies]
    verbs: [get, list]
  - apiGroups: [batch]
    resources: [jobs, cronjobs]
    verbs: [get, list]
  - apiGroups: [autoscaling]
    resources: [horizontalpodautoscalers]
    verbs: [get, list]
  - apiGroups: [policy]
    resources: [poddisruptionbudgets]
    verbs: [get, list]
  # Optional, see below
  - apiGroups: ['']
    resources: [secrets]
    verbs: [get, list]
```

The last rule lets Backstage's account read **all** Secrets of the namespace. The
tab only shows those with the label of the Component, with masked values. Without
the rule, remove `secrets` from the types below, or the tab says that they are
missing.

The types under **Other objects** can be changed in `app-config.yaml`, for example
to add custom resources. This replaces the whole default list, which is in
[config.ts](./src/service/config.ts):

```yaml
kubernetesWorkloads:
  objectTypes:
    - { apiVersion: v1, plural: services }
    - { apiVersion: networking.k8s.io/v1, plural: ingresses }
    - { apiVersion: cert-manager.io/v1, plural: certificates }
```

## Set up kubectl and k9s

This is optional, and off without a `cli` section in the config. Each terminal
runs in its own pod in the cluster, not in the Backstage backend, and is deleted
when it is closed. Its kubeconfig has one context for each namespace of the
Component, or of all Components of a System that the user has access to.

1. Create a namespace for the pods. **Give nobody else access to it**, because it
   has the accounts of all teams:

   ```yaml
   apiVersion: v1
   kind: Namespace
   metadata:
     name: backstage-terminals
     labels:
       pod-security.kubernetes.io/enforce: restricted
   ---
   apiVersion: rbac.authorization.k8s.io/v1
   kind: Role
   metadata:
     name: backstage-terminals
     namespace: backstage-terminals
   rules:
     - apiGroups: ['']
       resources: [pods]
       verbs: [create, get, list, delete]
     - apiGroups: ['']
       resources: [pods/exec]
       verbs: [get, create]
     - apiGroups: ['']
       resources: [secrets]
       verbs: [create, patch, list, delete]
     - apiGroups: ['']
       resources: [serviceaccounts/token]
       verbs: [create]
   ```

   Bind the Role to Backstage's service account with a RoleBinding. Also add a
   NetworkPolicy that only allows DNS and the API server. All of this is in
   [the test stack](../../dev/stack/k3s/backstage.yaml).

2. For each allowed namespace, create two service accounts **in
   `backstage-terminals`**, and bind them in the allowed namespace. In that
   namespace itself, users who can edit could create tokens that outlive their
   terminal:

   ```yaml
   apiVersion: v1
   kind: ServiceAccount
   metadata:
     name: payments-prod-view # <namespace>-view and <namespace>-edit
     namespace: backstage-terminals
   ---
   apiVersion: rbac.authorization.k8s.io/v1
   kind: RoleBinding
   metadata:
     name: backstage-terminals-view
     namespace: payments-prod
   roleRef:
     apiGroup: rbac.authorization.k8s.io
     kind: ClusterRole
     name: view # or edit, or a role of your own
   subjects:
     - kind: ServiceAccount
       name: payments-prod-view
       namespace: backstage-terminals
   ```

3. Switch it on in `app-config.yaml`:

   ```yaml
   kubernetesWorkloads:
     cli:
       namespace: backstage-terminals # This and the rest are optional
       image: derailed/k9s:v0.60.0 # Needs a shell, kubectl and k9s
       clusters: [production] # All clusters by default
       maxSessionsPerUser: 2
   ```

   `terminal.idleTimeout` and `terminal.maxDuration` also apply here.

## Access

| Permission                                 | Allows                                                                        |
| ------------------------------------------ | ----------------------------------------------------------------------------- |
| `kubernetes-workloads.entity.read`         | Seeing workloads and their pods. Needed for the rest                          |
| `kubernetes-workloads.entity.restart`      | Restarting workloads                                                          |
| `kubernetes-workloads.entity.exec`         | Opening a terminal, **including the secrets of the pod**                      |
| `kubernetes-workloads.entity.logs`         | Reading the logs of pods                                                      |
| `kubernetes-workloads.entity.objects`      | Seeing other objects, and all objects as YAML. Values of Secrets are masked   |
| `kubernetes-workloads.entity.reveal`       | Seeing the values of Secrets. Also needs `objects`                            |
| `kubernetes-workloads.entity.kubectl-view` | `kubectl` and `k9s` with the role `view`: no changes and no Secrets           |
| `kubernetes-workloads.entity.kubectl-edit` | The same with the role `edit`: changes, shells, **and the values of Secrets** |

Users also need `catalog.entity.read`. All of them accept catalog conditions such
as `IS_ENTITY_OWNER`. For a System, each of its Components is checked.

In a conditional policy, use at most three of them for each entry, and add another
entry for the same role for the rest. RBAC stores 255 characters of permissions
for each entry. With more, it keeps the old policy and only logs an error.

**In RBAC policies, the action of all of them is `use`**, not `read` or `update`.
With those, a general policy such as `catalog-entity, read, allow` would also
give access to pods.

## Good to know

- **kubectl and k9s reach the whole namespace**, not only objects with the label
  of the Component. Kubernetes has no roles for labels.
- **`kubectl-edit` can read Secrets** without `reveal` and without a
  `secret-reveal` event. ArgoCD may undo changes that are made with it.
- For kubectl and k9s, Kubernetes sees the service account, such as
  `payments-prod-edit`. The Backstage events `kubectl-session-start` and
  `kubectl-session-end` say who has used it, but not which commands were run.
- If the backend crashes, its kubectl and k9s terminals are removed soon after
  `maxDuration`. Until then they count for `maxSessionsPerUser`.
- **Kubernetes sees one account.** Who did what is in the Backstage audit log:
  `workload-restart`, `pod-logs-read`, `secret-reveal`, `pod-exec-start` and
  `pod-exec-end`. What is typed in a terminal, the text of logs and the values of
  Secrets are not recorded.
- **Only Secrets are masked.** Passwords in ConfigMaps, in environment variables
  or in logs are visible to everyone with the permission.
- **Events are not shown**, because they do not have the labels of a Component.
- **Full-screen programs can outlive the terminal.** Closing it sends Ctrl+C and
  Ctrl+D, which ends the shell and normal commands. A program that ignores both,
  such as `vi`, keeps running until the pod is replaced.
- **Losing a permission does not close open terminals and live logs**, including
  kubectl and k9s. They end after `maxDuration` at the latest.
- A restart does the same as `kubectl rollout restart`. Paused Deployments and
  the `OnDelete` update strategy are refused, because no pod would be replaced.
- Terminals use `bash`, or `sh` if there is none. Images without a shell, such
  as distroless ones, have no terminal.
- Terminals use WebSockets on `/api/kubernetes/workloads/exec` and
  `/api/kubernetes/workloads/cli`. Proxies in front of Backstage have to allow them.

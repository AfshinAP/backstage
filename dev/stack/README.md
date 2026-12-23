# Local test stack

GitLab, ArgoCD (in k3s), Keycloak, Consul and Vault for trying the "Change Helm
values" template and the Consul, Vault and Kubernetes tabs. Backstage runs on the host.

```sh
yarn stack:up     # start and seed; safe to run again
yarn start        # Backstage on http://localhost:3000
yarn stack:down   # stop; data is kept
```

Add this line to the hosts file once, as administrator:
`127.0.0.1 gitlab`

Needs about 7 GB of free memory and 10 GB of disk. To start from scratch, run
`docker compose -f dev/stack/docker-compose.yaml down --volumes`, which deletes
the data of this stack, and then delete `dev/stack/.env`.

## Try it

1. Sign in as `alice` (password: `USER_PASSWORD` in `dev/stack/.env`).
2. **Create → Change Helm values**. Enter any ticket such as `ABC-1`, pick
   **Payments**, and change **Replicas** to `2`.
   On the next pages, you can also draft changes to the Consul keys and Vault
   secrets of **payments-web**. They are written when the template runs. Leave
   the Helm values as they are to only change Consul or Vault.
3. The last page shows a diff of the changes. After **Create**, the task waits
   for two approvals. Open **Approvals** as `carol`, who is in the group that
   owns Payments, and as `admin` for the platform. Use a private window for each,
   with the same password. `alice` cannot approve her own request.
4. Check the merged request in GitLab under `group/payments`, and the two pods
   in the `payments-prod` application in ArgoCD.

To try the **GitLab** tab, open the **Payments** system as `alice`, commit to a
new branch and open a merge request. Then merge it as `admin`.

To try the **Consul** tab, open the **payments-web** component as `alice` and
choose **Consul**. `admin` also sees it on **billing-api**. Consul's own UI is
on http://localhost:8500; sign in with `CONSUL_MANAGEMENT_TOKEN` from
`dev/stack/.env` to compare.

To try the **Vault** tab, open the same components and choose **Vault**. The
`database` secret has two versions to compare. Only `admin` can destroy
secrets. Vault's own UI is on http://localhost:8200; sign in with
`VAULT_ROOT_TOKEN`. Vault keeps its data in memory: after its container has
restarted, run `yarn stack:up` again, then restart Backstage.

To try the **Kubernetes** tab, open **payments-web** or the **Payments** system
as `alice` and choose **Kubernetes**. Restart the deployment, or click a pod to
read its logs or open a terminal. **Other objects** has a Secret whose value only
`admin` can reveal. **kubectl** and **k9s** open a terminal for the namespace, in
which `alice` can only look and `admin` can also change things. `admin` also sees
the tab on **billing-api**. Compare with
`docker compose -f dev/stack/docker-compose.yaml exec k3s kubectl get pods -A`.

`bob` has no role, so sees nothing. `admin` manages RBAC.

The stack is for local testing only: plain HTTP, and a privileged k3s container.

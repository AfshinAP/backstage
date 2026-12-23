# scaffolder-approvals

Lets a software template wait until other people have approved its changes. They
see the changes like `git diff` on the **Approvals** page.

## Use it in a template

Put an `approval:wait` step after the steps that check the changes, and before
the first one that writes something:

```yaml
- id: approval
  name: Wait for approval
  action: approval:wait
  input:
    title: Change ${{ parameters.system }}
    approvals:
      - name: Product owner
        ownerOf:
          - ${{ parameters.system }}
      - name: Platform
        groups: [group:default/platform-admins]
        minApprovals: 1 # The default
    allowSelfApproval: false # The default
    timeout: { hours: 8 } # The default
    diffs:
      - ${{ steps.prepare.output.diffs }}
```

- Every entry of `approvals` is needed. `groups` names the approvers, and
  `ownerOf` takes the owners of catalog entities.
- An approval counts for all entries that the person can approve. One rejection
  ends the task.
- `ownerOf` must be what the steps really change. Do not use a parameter that
  the other steps ignore, because a user could then choose their own approvers.
- The step fails if an entity, owner or group is missing, or if there are no
  changes. It skips values of steps that did not run.
- `diffs` is returned by `helm-values:prepare`, `consul-kv:check` and
  `vault-kv:check`. Other actions can make it with `createTextDiff` from
  `@internal/backstage-plugin-scaffolder-approvals-common`.
- The systems can change while the task waits, so check them again afterwards.
  See [the Helm values template](../../examples/helm-values-change/template.yaml).

To show the approvals on the task page too, list the template:

```yaml
app:
  extensions:
    - scaffolder-template-outputs:scaffolder-approvals/task-approvals:
        config:
          templateRefs:
            - template:default/helm-values-change
```

## Show a diff in the form

`HelmValuesDiff`, `ConsulChangesDiff` and `VaultChangesDiff` are form fields that
only show something. Put them on the last page of the template, with the name of
the parameter in `ui:options.changesField`.

## Access

Only the person who made a request and members of its groups can see it. Groups
come from the login, so new members have to sign in again. Decisions are in the
audit log, and approvers get a notification.

## Limits

- **Login time**: a task acts with the login of the person who started it. It
  must last for the wait and 30 more minutes for the steps after it. Set
  `auth.backstageTokenExpiration`, which is 1 hour by default and 24 hours at
  most. It applies to all logins. The wait is shortened if the login ends sooner.
- **Restarts**: a restart of the backend ends waiting tasks. They have to be
  started again. Such a request is shown as **Task stopped** after a minute.
- **Tasks**: a waiting task counts for `scaffolder.concurrentTasksLimit`.
- **Stored values**: the diffs stay in the database of this plugin, with the
  values of Helm and Consul. Values from Vault are never in them.
- **Other ways to change things**: only the template needs approval. People with
  the permissions for the **Consul** and **Vault** tabs can still use those.

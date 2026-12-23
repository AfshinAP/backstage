# vault-kv

Adds a **Vault** tab to Components in the catalog. Users see, create and edit the
secrets of their component as key/value pairs or JSON, and work with their
history: compare, restore, delete, undelete and destroy versions.

Needs a **KV version 2** secret engine. Version 1 has no history.

The community Vault plugin only lists secrets and links to Vault. This plugin
uses the same annotations, so entities do not have to change.

## Set up a component

1. Annotate the Component with its folder in Vault:

   ```yaml
   metadata:
     annotations:
       vault.io/secrets-path: apps/payments-web
       # Optional, if it is not the default engine
       vault.io/secrets-engine: team-secrets
   ```

2. Allow the owner of the Component to use the folder in `app-config.yaml`.
   Otherwise a team could reach the secrets of another team by changing its
   annotation:

   ```yaml
   vault:
     url: https://vault.example.com
     token: ${VAULT_TOKEN}
     secretEngine: secret # Default
     namespace: my-namespace # Optional, Vault Enterprise
     allowedPaths:
       - path: apps/payments-web
         owners: [group:default/payments]
       - path: apps/payments-web
         engine: team-secrets
         owners: [group:default/payments]
   ```

   An entry includes everything below its folder. Restart the backend after a
   change.

3. Give the owners a role with the permissions below. In
   [the example policies](../../rbac), add the group to
   `role:default/vault-kv-editors`.

## Vault token

All requests use the token from the config, which never reaches the browser.
Limit its policy to the folders in `allowedPaths`:

```hcl
path "secret/data/apps/payments-web/*"     { capabilities = ["create", "read", "update"] }
path "secret/subkeys/apps/payments-web/*"  { capabilities = ["read"] }
path "secret/metadata/apps/payments-web/*" { capabilities = ["read", "list", "delete"] }
path "secret/delete/apps/payments-web/*"   { capabilities = ["update"] }
path "secret/undelete/apps/payments-web/*" { capabilities = ["update"] }
path "secret/destroy/apps/payments-web/*"  { capabilities = ["update"] }
```

Backstage does not renew the token. Renew or replace it before it expires.

## Access

| Permission                | Allows                                                        |
| ------------------------- | ------------------------------------------------------------- |
| `vault-kv.entity.read`    | Names of secrets, their keys and history. Needed for the rest |
| `vault-kv.entity.reveal`  | Seeing and comparing values, including old versions           |
| `vault-kv.entity.create`  | Adding secrets                                                |
| `vault-kv.entity.update`  | Restoring versions and, together with `reveal`, editing       |
| `vault-kv.entity.delete`  | Deleting and undeleting versions                              |
| `vault-kv.entity.destroy` | Removing versions, or secrets with their history, for good    |

Users also need `catalog.entity.read`. All of them accept catalog conditions such
as `IS_ENTITY_OWNER`.

**In RBAC policies, the action of all of them is `use`**, not `read` or `update`.
With those, a general policy such as `catalog-entity, read, allow` would also
give access to secrets.

## Software templates

`VaultChangesEditor` is a form field that drafts changes for the Components of a
System. Two scaffolder actions work with its result, as the user who started the
task:

- `vault-kv:check` records the request in the audit log
  (`vault-kv-change-request`) and checks all changes, without writing.
- `vault-kv:apply` writes them one by one. If one fails, the error lists what was
  written before. Nothing is rolled back.

See [the example template](../../examples/helm-values-change/template.yaml).
Deleting is not possible in templates.

The form data only has the names of secrets and fields. The values are in the
scaffolder secret `vaultChanges`, which is not shown in the task or its log. The
scaffolder keeps it in its database, not encrypted, until the task is picked up.
**Do not turn on task recovery** (`scaffolder.taskRecovery` or
`EXPERIMENTAL_recovery`): it would keep the values for longer.

## Good to know

- **Vault sees one account**, so its history cannot tell who made a change. That
  is in the Backstage audit log, without values: `secret-reveal`,
  `secret-create`, `secret-update`, `secret-restore`, `secret-destroy`,
  `version-delete`, `version-undelete` and `version-destroy`.
- **Nothing is overwritten by accident.** Saving and restoring fail if someone
  else has added a version in the meantime.
- **Vault only keeps some versions**, 10 by default (`max_versions`).
- Folders cannot be deleted. Vault removes them with their last secret.
- Secrets with values that are not text can only be edited as JSON. Whole
  numbers above 2^53 are refused, because they would be rounded.
- If a key occurs twice in the JSON, the last one is used, as in Vault.
- Secrets can have at most 1 MB.
- Names with empty, `.` or `..` path segments cannot be opened.

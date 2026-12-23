# consul-kv

Adds a **Consul** tab to Components in the catalog. Users see, create, edit and
delete the Consul KV config of their component, in the same kind of editor as in
Consul's own UI (CodeMirror with YAML highlighting).

## Set up a component

1. Annotate the Component with its folder in Consul:

   ```yaml
   metadata:
     annotations:
       consul.io/kv-prefix: apps/payments-web
   ```

2. Allow the owner of the Component to use the folder in `app-config.yaml`.
   Otherwise a team could reach the config of another team by changing its
   annotation:

   ```yaml
   consul:
     url: https://consul.example.com
     token: ${CONSUL_HTTP_TOKEN}
     # Optional
     datacenter: dc1
     namespace: my-namespace # Consul Enterprise
     partition: my-partition # Consul Enterprise
     allowedPrefixes:
       - prefix: apps/payments-web
         owners: [group:default/payments]
   ```

An entry includes everything below its folder. Restart the backend after a
change.

3. Give the owners a role with the permissions below. In
   [the example policies](../../rbac), add the group to
   `role:default/consul-kv-editors`.

## Consul token

All requests use the token from the config, which never reaches the browser.
Limit it to the folders in `allowedPrefixes`:

```hcl
key_prefix "apps/payments-web/" {
  policy = "write"
}
```

If the servers set `acl.enable_key_list_policy`, `write` includes listing too.

## Access

| Permission                | Allows                                             |
| ------------------------- | -------------------------------------------------- |
| `consul-kv.entity.read`   | Seeing keys and values. Needed for everything else |
| `consul-kv.entity.create` | Adding keys and folders                            |
| `consul-kv.entity.update` | Changing the value of existing keys                |
| `consul-kv.entity.delete` | Deleting keys, and folders with everything in them |

Users also need `catalog.entity.read`. All of them accept catalog conditions such
as `IS_ENTITY_OWNER`.

**In RBAC policies, the action of all of them is `use`**, not `read` or `update`.
With those, a general policy such as `catalog-entity, read, allow` would also
give access to Consul.

## Software templates

`ConsulChangesEditor` is a form field that drafts changes for the Components of a
System. Two scaffolder actions work with its result, as the user who started the
task:

- `consul-kv:check` records the request in the audit log
  (`consul-kv-change-request`) and checks all changes, without writing.
- `consul-kv:apply` writes them one by one. If one fails, the error lists what was
  written before. Nothing is rolled back.

See [the example template](../../examples/helm-values-change/template.yaml).
**Drafted values are stored with the task** and shown on its review page.
Deleting is not possible in templates.

## Good to know

- **Consul sees one account.** Who did what is in the Backstage audit log
  (`key-create`, `key-update`, `key-delete`, `folder-delete`), without values.
- **Nothing is overwritten by accident.** Saving or deleting a key fails if
  someone else has changed it in the meantime. Deleting a folder does not check
  this.
- **There is no undo.** Consul does not keep old versions of a key.
- **Values are shown to everyone who may read them.** Keep secrets in a secret
  store such as Vault.
- Values can have at most 512 KB. Values that are not text can only be deleted.
- Keys with empty, `.` or `..` path segments cannot be opened.

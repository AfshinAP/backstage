# gitlab-repo

Adds a **GitLab** tab to Systems in the catalog. Users work on the repository in
GitLab's own Web IDE, and create, review and merge merge requests, without a
GitLab account.

## Set up a system

1. Annotate the System in the catalog:

   ```yaml
   metadata:
     annotations:
       gitlab.com/project-slug: group/project
       # Only needed when several GitLab integrations have a token
       gitlab.com/instance: gitlab.example.com
   ```

2. Add `.backstage/gitlab-repo.yaml` to the default branch of the project. It
   stops other systems from claiming the project:

   ```yaml
   version: 1
   systems:
     - system:default/my-system
   ```

The GitLab host comes from `integrations.gitlab`. Its token needs the `api`
scope.

## Access

| Permission                  | Allows                                                                       |
| --------------------------- | ---------------------------------------------------------------------------- |
| `gitlab-repo.entity.read`   | Seeing files, branches and merge requests                                    |
| `gitlab-repo.entity.update` | Creating, changing and deleting unprotected branches, opening merge requests |
| `gitlab-repo.entity.merge`  | Merging                                                                      |

Users also need `catalog.entity.read`. All of them accept catalog conditions such
as `IS_ENTITY_OWNER`. See [the example policies](../../rbac).

**In RBAC policies, the action of all of them is `use`**, not `read` or `update`.
With those, a general policy such as `catalog-entity, update, allow` would also
allow committing and merging.

Nobody can commit directly to the default branch or a protected branch, or force
push. When merging, GitLab still enforces approvals, pipelines and conflicts.

## Good to know

- **GitLab sees one account.** Commits carry the user's name and email, but
  GitLab records pushes, merge requests and merges under the account of the
  integration token. Who did what is in the Backstage audit log (`commit`,
  `branch-create`, `branch-delete`, `merge-request-create`,
  `merge-request-merge`).
- **Pipelines run as that account.** Whoever can change `.gitlab-ci.yml` on a
  branch can run jobs with its rights. Use a group access token with the lowest
  role that works, never the token of an administrator.
- **Several backend instances** need a shared `backend.cache`, such as Redis.
  Otherwise the Web IDE fails when a request reaches another instance.
- A **reverse proxy** must pass encoded slashes (`%2F`) through unchanged.
- Git does not store empty folders. A folder is saved with its first file.
- Uncommitted changes in the Web IDE are kept in the browser.

## How the Web IDE is connected

`@gitlab/web-ide` runs in an iframe and is given this backend in place of GitLab,
with a session token in place of a GitLab token. [`proxy.ts`](./src/ide/proxy.ts)
accepts only the requests that the IDE needs, checks the user's permissions for
each one, and sends it on with the integration token, which never reaches the
browser.

The package only has development releases, so its version is pinned. After an
upgrade, check in the browser that opening, committing and switching branches
still work: a new version may need requests that the proxy does not know yet.

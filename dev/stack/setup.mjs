// Starts the local stack, seeds it and writes app-config.local.yaml.
// Safe to run again: existing data and credentials are reused.
import { execFileSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { lookup } from 'node:dns/promises';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const dir = fileURLToPath(new URL('.', import.meta.url));
const root = join(dir, '..', '..');
const envFile = join(dir, '.env');
const localConfig = join(root, 'app-config.local.yaml');
const MARKER = '# Written by dev/stack/setup.mjs';
const GITLAB = 'http://localhost:8929/api/v4';
const ARGOCD = 'http://localhost:8081/api/v1';
const CONSUL = 'http://localhost:8500/v1';
const VAULT = 'http://localhost:8200/v1';

const env = Object.fromEntries(
  existsSync(envFile)
    ? readFileSync(envFile, 'utf8')
        .split(/\r?\n/)
        .filter(line => line.includes('='))
        .map(line => line.split(/=(.*)/s).slice(0, 2))
    : [],
);
const save = () =>
  writeFileSync(
    envFile,
    Object.entries(env)
      .map(([k, v]) => `${k}=${v}\n`)
      .join(''),
  );
const secret = () => `Aa1-${randomBytes(18).toString('base64url')}`;

const compose = (args, options = {}) =>
  execFileSync('docker', ['compose', ...args], {
    cwd: dir,
    encoding: 'utf8',
    stdio: ['pipe', 'pipe', 'inherit'],
    ...options,
  });
const kubectl = (args, input, options) =>
  compose(['exec', '-T', 'k3s', 'kubectl', ...args], { input, ...options });

const log = message => console.log(`> ${message}`);

async function waitFor(what, check, minutes = 15) {
  log(`Waiting for ${what}`);
  const deadline = Date.now() + minutes * 60_000;
  let last;
  while (Date.now() < deadline) {
    try {
      const result = await check();
      if (result) return result;
    } catch (error) {
      last = error;
    }
    await sleep(5000);
  }
  throw new Error(`Timed out waiting for ${what}. ${last?.message ?? ''}`);
}

async function request(url, { token, headers, body, ...init } = {}) {
  const response = await fetch(url, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      ...(token && { Authorization: `Bearer ${token}` }),
      ...headers,
    },
    body: body && JSON.stringify(body),
  });
  const text = await response.text();
  if (!response.ok) {
    const error = new Error(`${url}: ${response.status} ${text.slice(0, 300)}`);
    error.status = response.status;
    throw error;
  }
  return text ? JSON.parse(text) : undefined;
}

const gitlab = (path, options) =>
  request(`${GITLAB}${path}`, { token: env.GITLAB_TOKEN, ...options });

const orNull = promise =>
  promise.catch(error => {
    if (error.status === 404) return null;
    throw error;
  });

/** Keycloak only imports realm.json once, so users added later are missing. */
async function ensureKeycloakUsers() {
  const base = 'http://localhost:8080';
  const login = await fetch(
    `${base}/realms/master/protocol/openid-connect/token`,
    {
      method: 'POST',
      body: new URLSearchParams({
        grant_type: 'password',
        client_id: 'admin-cli',
        username: 'admin',
        password: env.KEYCLOAK_ADMIN_PASSWORD,
      }),
    },
  );
  if (!login.ok) throw new Error(`Keycloak admin login: ${login.status}`);
  const { access_token: token } = await login.json();
  const users = `${base}/admin/realms/backstage/users`;
  const realm = JSON.parse(
    readFileSync(join(dir, 'keycloak', 'realm.json'), 'utf8').replaceAll(
      '${USER_PASSWORD}',
      env.USER_PASSWORD,
    ),
  );
  for (const user of realm.users) {
    // Service accounts belong to their client.
    if (user.serviceAccountClientId) continue;
    const query = new URLSearchParams({
      username: user.username,
      exact: 'true',
    });
    if ((await request(`${users}?${query}`, { token })).length) continue;
    log(`Adding ${user.username} to Keycloak`);
    await request(users, { method: 'POST', token, body: user });
  }
}

async function ensureGitlabToken() {
  if (env.GITLAB_TOKEN && (await gitlab('/user').catch(() => null))) return;
  log('Creating the GitLab token (takes about a minute)');
  env.GITLAB_TOKEN = `glpat-${randomBytes(20).toString('base64url')}`;
  const script = [
    "user = User.find_by_username('root')",
    "user.personal_access_tokens.where(name: 'backstage').find_each(&:revoke!)",
    "token = user.personal_access_tokens.build(name: 'backstage', scopes: ['api'], expires_at: 364.days.from_now)",
    "token.set_token(ENV.fetch('NEW_TOKEN'))",
    'token.organization = user.organization if token.respond_to?(:organization=)',
    'token.save!',
  ].join('; ');
  compose(
    [
      'exec',
      '-T',
      '-e',
      'NEW_TOKEN',
      'gitlab',
      'gitlab-rails',
      'runner',
      script,
    ],
    { env: { ...process.env, NEW_TOKEN: env.GITLAB_TOKEN } },
  );
  // `-e NEW_TOKEN` keeps the token out of the process list.
  await gitlab('/user');
  save();
}

function seedFiles(folder = join(dir, 'gitlab-seed')) {
  return readdirSync(folder, { withFileTypes: true }).flatMap(entry => {
    const path = join(folder, entry.name);
    if (entry.isDirectory()) return seedFiles(path);
    return [
      {
        action: 'create',
        file_path: relative(join(dir, 'gitlab-seed'), path)
          .split(sep)
          .join('/'),
        content: readFileSync(path, 'utf8').replace(/\r\n/g, '\n'),
      },
    ];
  });
}

async function ensureProject() {
  let group = await orNull(gitlab('/groups/group'));
  group ??= await gitlab('/groups', {
    method: 'POST',
    body: { name: 'group', path: 'group' },
  });
  let project = await orNull(gitlab('/projects/group%2Fpayments'));
  project ??= await gitlab('/projects', {
    method: 'POST',
    body: {
      name: 'payments',
      path: 'payments',
      namespace_id: group.id,
      // There is no runner, so pipelines would never finish.
      auto_devops_enabled: false,
      builds_access_level: 'disabled',
    },
  });
  const seeded = await orNull(
    gitlab(
      `/projects/${project.id}/repository/files/.backstage%2Fhelm-values.yaml?ref=main`,
    ),
  );
  if (!seeded) {
    log('Adding the Helm chart and values to group/payments');
    await gitlab(`/projects/${project.id}/repository/commits`, {
      method: 'POST',
      body: {
        branch: 'main',
        commit_message: 'Add Helm chart and values',
        actions: seedFiles(),
      },
    });
  }
  // Older projects have a chart without the labels that Backstage looks for, or
  // without the objects that it shows.
  const actions = [];
  for (const file of seedFiles()) {
    if (!file.file_path.startsWith('chart/templates/')) continue;
    const path = encodeURIComponent(file.file_path);
    const current = await orNull(
      gitlab(`/projects/${project.id}/repository/files/${path}?ref=main`),
    );
    const isLabelled =
      current &&
      Buffer.from(current.content, 'base64')
        .toString()
        .includes('backstage.io/kubernetes-id');
    if (!isLabelled) {
      actions.push({ ...file, action: current ? 'update' : 'create' });
    }
  }
  if (actions.length) {
    log('Updating the Helm chart for the Kubernetes tab');
    await gitlab(`/projects/${project.id}/repository/commits`, {
      method: 'POST',
      body: {
        branch: 'main',
        commit_message: 'Update the Helm chart for the Kubernetes tab',
        actions,
      },
    });
  }
  // Added separately, for projects that were seeded before this file existed.
  const linkFile = '.backstage/gitlab-repo.yaml';
  const file = `/projects/${project.id}/repository/files/${encodeURIComponent(
    linkFile,
  )}`;
  if (!(await orNull(gitlab(`${file}?ref=main`)))) {
    log('Linking group/payments to its system in the catalog');
    await gitlab(file, {
      method: 'POST',
      body: {
        branch: 'main',
        commit_message: 'Link the project to its Backstage system',
        content: seedFiles().find(f => f.file_path === linkFile).content,
      },
    });
  }
  return project;
}

/** A read-only token for ArgoCD, limited to this project. */
async function ensureRepoCredentials(project) {
  const valid =
    env.ARGOCD_REPO_TOKEN &&
    (await orNull(
      gitlab(`/projects/${project.id}`, { token: env.ARGOCD_REPO_TOKEN }),
    ).catch(() => null));
  if (!valid) {
    const expires = new Date(Date.now() + 360 * 86_400_000);
    const created = await gitlab(`/projects/${project.id}/access_tokens`, {
      method: 'POST',
      body: {
        name: 'argocd',
        scopes: ['read_repository'],
        access_level: 20,
        expires_at: expires.toISOString().slice(0, 10),
      },
    });
    env.ARGOCD_REPO_TOKEN = created.token;
    save();
  }
  kubectl(
    ['apply', '-f', '-'],
    JSON.stringify({
      apiVersion: 'v1',
      kind: 'Secret',
      metadata: {
        name: 'repo-payments',
        namespace: 'argocd',
        labels: { 'argocd.argoproj.io/secret-type': 'repository' },
      },
      stringData: {
        type: 'git',
        url: 'http://gitlab:8929/group/payments.git',
        username: 'argocd',
        password: env.ARGOCD_REPO_TOKEN,
      },
    }),
  );
}

async function ensureArgocdToken() {
  const valid =
    env.ARGOCD_AUTH_TOKEN &&
    (await request(`${ARGOCD}/applications`, {
      token: env.ARGOCD_AUTH_TOKEN,
    }).catch(() => null));
  if (!valid) {
    const encoded = kubectl([
      '-n',
      'argocd',
      'get',
      'secret',
      'argocd-initial-admin-secret',
      '-o',
      'jsonpath={.data.password}',
    ]);
    env.ARGOCD_ADMIN_PASSWORD = Buffer.from(encoded, 'base64').toString();
    const session = await request(`${ARGOCD}/session`, {
      method: 'POST',
      body: { username: 'admin', password: env.ARGOCD_ADMIN_PASSWORD },
    });
    const created = await request(`${ARGOCD}/account/backstage/token`, {
      method: 'POST',
      token: session.token,
      body: {},
    });
    env.ARGOCD_AUTH_TOKEN = created.token;
    save();
  }
}

async function firstSync(project) {
  const { commit } = await gitlab(
    `/projects/${project.id}/repository/branches/main`,
  );
  const app = `${ARGOCD}/applications/payments-prod`;
  const token = env.ARGOCD_AUTH_TOKEN;
  const get = () => request(`${app}?refresh=normal`, { token });
  const current = await waitFor(
    'ArgoCD to read the GitLab repository',
    async () => {
      const found = await get();
      const failed = found.status?.conditions?.find(c =>
        c.type.endsWith('Error'),
      );
      if (failed) throw new Error(failed.message);
      return (
        found.status?.sync?.revision === commit.id &&
        ['Synced', 'OutOfSync'].includes(found.status.sync.status) &&
        found
      );
    },
  );
  if (current.status.sync.status !== 'Synced') {
    log('Deploying payments-prod');
    await request(`${app}/sync`, { method: 'POST', token, body: {} });
  }
  await waitFor('payments-prod to be Synced and Healthy', async () => {
    const found = await get();
    return (
      found.status.sync.status === 'Synced' &&
      found.status.health.status === 'Healthy'
    );
  });
}

/** A token for Backstage that only reaches `apps/`, and some keys to look at. */
async function ensureConsul() {
  const consul = (
    path,
    { token = env.CONSUL_MANAGEMENT_TOKEN, ...options } = {},
  ) =>
    request(`${CONSUL}${path}`, {
      ...options,
      headers: { 'X-Consul-Token': token },
    });
  await waitFor(
    'Consul',
    async () => (await request(`${CONSUL}/status/leader`)) !== '',
  );
  // The ACL system is ready a moment after the leader.
  const policies = await waitFor('Consul ACLs', () => consul('/acl/policies'));
  if (!policies.some(policy => policy.Name === 'backstage')) {
    await consul('/acl/policy', {
      method: 'PUT',
      body: {
        Name: 'backstage',
        Rules: 'key_prefix "apps/" { policy = "write" }',
      },
    });
  }
  const valid =
    env.CONSUL_HTTP_TOKEN &&
    (await consul('/acl/token/self', { token: env.CONSUL_HTTP_TOKEN }).catch(
      () => null,
    ));
  if (!valid) {
    const created = await consul('/acl/token', {
      method: 'PUT',
      body: { Description: 'Backstage', Policies: [{ Name: 'backstage' }] },
    });
    env.CONSUL_HTTP_TOKEN = created.SecretID;
    save();
  }

  const keys = {
    'apps/payments-web/config.yaml':
      'server:\n  port: 8080\nlogging:\n  level: info\n',
    'apps/payments-web/feature-flags.json': '{\n  "newCheckout": false\n}\n',
    'apps/payments-web/db/host': 'postgres.payments.local',
    'apps/billing-api/config.yaml': 'currency: EUR\n',
  };
  for (const [key, value] of Object.entries(keys)) {
    // `cas=0` keeps what is already there.
    const response = await fetch(`${CONSUL}/kv/${key}?cas=0`, {
      method: 'PUT',
      headers: { 'X-Consul-Token': env.CONSUL_HTTP_TOKEN },
      body: value,
    });
    if (!response.ok) {
      throw new Error(`Could not add ${key} to Consul: ${response.status}`);
    }
  }
}

/** A token for Backstage that only reaches `apps/`, and some secrets. */
async function ensureVault() {
  const vault = (
    path,
    { token: vaultToken = env.VAULT_ROOT_TOKEN, ...options } = {},
  ) =>
    request(`${VAULT}${path}`, {
      ...options,
      headers: { 'X-Vault-Token': vaultToken },
    });
  // Also waits for the engine, which is ready a moment after Vault itself.
  await waitFor('Vault', () => vault('/secret/config'));
  await vault('/sys/policies/acl/backstage', {
    method: 'PUT',
    body: {
      policy: `
        path "secret/data/apps/*" { capabilities = ["create", "read", "update"] }
        path "secret/subkeys/apps/*" { capabilities = ["read"] }
        path "secret/metadata/apps/*" { capabilities = ["read", "list", "delete"] }
        path "secret/delete/apps/*" { capabilities = ["update"] }
        path "secret/undelete/apps/*" { capabilities = ["update"] }
        path "secret/destroy/apps/*" { capabilities = ["update"] }
      `,
    },
  });
  const valid =
    env.VAULT_TOKEN &&
    (await vault('/auth/token/lookup-self', { token: env.VAULT_TOKEN }).catch(
      () => null,
    ));
  if (!valid) {
    const created = await vault('/auth/token/create-orphan', {
      method: 'POST',
      body: {
        display_name: 'backstage',
        policies: ['backstage'],
        period: '768h',
      },
    });
    env.VAULT_TOKEN = created.auth.client_token;
    save();
  }

  // One entry per version, oldest first
  const secrets = {
    'apps/payments-web/database': [
      { host: 'postgres.payments.local', password: 'example-1' },
      {
        host: 'postgres.payments.local',
        password: 'example-2',
        username: 'payments',
      },
    ],
    'apps/payments-web/oauth/google': [
      { clientId: 'example', scopes: ['openid', 'email'] },
    ],
    'apps/billing-api/database': [{ password: 'example' }],
  };
  for (const [path, versions] of Object.entries(secrets)) {
    // Keeps what is already there.
    if (await orNull(vault(`/secret/metadata/${path}`))) continue;
    for (const data of versions) {
      await vault(`/secret/data/${path}`, { method: 'POST', body: { data } });
    }
  }
}

/** Pods of nodes from containers with another hostname would never move. */
async function removeOldNodes() {
  const nodes = await waitFor('Kubernetes', () => {
    const names = kubectl(['get', 'nodes', '-o', 'name'], undefined, {
      stdio: 'pipe',
    })
      .trim()
      .split(/\s+/);
    return names.includes('node/k3s') && names;
  });
  const old = nodes.filter(node => node !== 'node/k3s');
  if (old.length) kubectl(['delete', ...old]);
}

/** The service account from k3s/backstage.yaml, which k3s creates itself. */
async function getClusterAccess() {
  const get = field =>
    kubectl(
      [
        '-n',
        'backstage',
        'get',
        'secret',
        'backstage-token',
        '-o',
        `jsonpath={.data.${field}}`,
      ],
      undefined,
      { stdio: 'pipe' },
    );
  return waitFor('the service account of Backstage', () => {
    const token = Buffer.from(get('token'), 'base64').toString();
    return token && { token, caData: get('ca\\.crt') };
  });
}

function writeLocalConfig(cluster) {
  if (existsSync(localConfig)) {
    if (!readFileSync(localConfig, 'utf8').startsWith(MARKER)) {
      throw new Error(
        `${localConfig} already exists and was not written by this script. Move it away first`,
      );
    }
  }
  const location = (target, kinds) =>
    `    - type: file\n      target: ${target}\n` +
    (kinds ? `      rules:\n        - allow: [${kinds}]\n` : '');
  writeFileSync(
    localConfig,
    `${MARKER}. It holds secrets and is ignored by Git.
auth:
  session:
    secret: ${env.SESSION_SECRET}
  providers:
    keycloak:
      development:
        clientSecret: ${env.KEYCLOAK_CLIENT_SECRET}

integrations:
  gitlab:
    - host: gitlab:8929
      baseUrl: http://gitlab:8929
      apiBaseUrl: http://gitlab:8929/api/v4
      token: ${env.GITLAB_TOKEN}

argocd:
  appLocatorMethods:
    - type: config
      instances:
        - name: primary
          url: http://localhost:8081
          token: ${env.ARGOCD_AUTH_TOKEN}

consul:
  url: http://localhost:8500
  token: ${env.CONSUL_HTTP_TOKEN}
  allowedPrefixes:
    - prefix: apps/payments-web
      owners: [group:default/helm-values-editors]
    - prefix: apps/billing-api
      owners: [group:default/others]

vault:
  url: http://localhost:8200
  token: ${env.VAULT_TOKEN}
  allowedPaths:
    - path: apps/payments-web
      owners: [group:default/helm-values-editors]
    - path: apps/billing-api
      owners: [group:default/others]

kubernetes:
  clusterLocatorMethods:
    - type: config
      clusters:
        - name: local
          title: Local k3s
          url: https://127.0.0.1:6443
          authProvider: serviceAccount
          serviceAccountToken: ${cluster.token}
          caData: ${cluster.caData}
          skipMetricsLookup: true

kubernetesWorkloads:
  allowedNamespaces:
    - namespace: payments-prod
      owners: [group:default/helm-values-editors]
    - namespace: billing-prod
      owners: [group:default/others]
  cli:
    namespace: backstage-terminals

catalog:
  providers:
    keycloakOrg:
      default:
        clientSecret: ${env.KEYCLOAK_CLIENT_SECRET}
  # Lists replace each other, so this repeats the ones from app-config.yaml.
  locations:
${location('../../examples/entities.yaml')}${location(
      '../../examples/template/template.yaml',
      'Template',
    )}${location(
      '../../examples/helm-values-change/template.yaml',
      'Template',
    )}${location('../../examples/org.yaml', 'User, Group')}${location(
      '../../dev/stack/entities.yaml',
    )}`,
  );
}

async function main() {
  for (const name of [
    'KEYCLOAK_ADMIN_PASSWORD',
    'KEYCLOAK_CLIENT_SECRET',
    'USER_PASSWORD',
    'GITLAB_ROOT_PASSWORD',
    'SESSION_SECRET',
    'VAULT_ROOT_TOKEN',
  ]) {
    env[name] ||= secret();
  }
  env.CONSUL_MANAGEMENT_TOKEN ||= randomUUID();
  save();

  log('Starting containers');
  compose(['up', '-d'], { stdio: 'inherit' });

  await waitFor('Keycloak', () =>
    request(
      'http://localhost:8080/realms/backstage/.well-known/openid-configuration',
    ),
  );
  await ensureKeycloakUsers();
  await waitFor(
    'GitLab (the first start takes about 10 minutes)',
    () =>
      compose(['ps', '--format', '{{.Health}}', 'gitlab']).trim() === 'healthy',
    25,
  );
  await removeOldNodes();
  await waitFor('ArgoCD', async () => {
    // Fails until the chart is installed, so its errors are not printed.
    kubectl(
      [
        '-n',
        'argocd',
        'rollout',
        'status',
        'deployment/argocd-server',
        '--timeout=10s',
      ],
      undefined,
      { stdio: 'pipe' },
    );
    return request('http://localhost:8081/api/version');
  });

  await ensureConsul();
  await ensureVault();
  await ensureGitlabToken();
  const project = await ensureProject();
  await ensureRepoCredentials(project);
  kubectl(
    ['apply', '-f', '-'],
    readFileSync(join(dir, 'argocd', 'application.yaml'), 'utf8'),
  );
  await ensureArgocdToken();
  await firstSync(project);
  const cluster = await getClusterAccess();
  writeLocalConfig(cluster);

  console.log(`
The stack is ready. Passwords are in dev/stack/.env
  Backstage  http://localhost:3000   alice / USER_PASSWORD   (run: yarn start)
  GitLab     http://gitlab:8929      root  / GITLAB_ROOT_PASSWORD
  ArgoCD     http://localhost:8081   admin / ARGOCD_ADMIN_PASSWORD
  Keycloak   http://localhost:8080   admin / KEYCLOAK_ADMIN_PASSWORD
  Consul     http://localhost:8500   token: CONSUL_MANAGEMENT_TOKEN
  Vault      http://localhost:8200   token: VAULT_ROOT_TOKEN`);

  const address = await lookup('gitlab').catch(() => null);
  if (address?.address !== '127.0.0.1') {
    console.log(`
ACTION NEEDED: 'gitlab' does not resolve to this machine, so Backstage cannot
reach GitLab yet. Run this once in an administrator PowerShell:
  Add-Content C:\\Windows\\System32\\drivers\\etc\\hosts "\`n127.0.0.1 gitlab"`);
  }
}

main().catch(error => {
  console.error(error.message);
  process.exit(1);
});

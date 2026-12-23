import {
  ApiBlueprint,
  createFrontendPlugin,
  discoveryApiRef,
  fetchApiRef,
} from '@backstage/frontend-plugin-api';
import { EntityContentBlueprint } from '@backstage/plugin-catalog-react/alpha';
import { GITLAB_PROJECT_ANNOTATION } from '@internal/backstage-plugin-gitlab-repo-common';
import { gitlabRepoApiRef, GitlabRepoClient } from './api';

const gitlabRepoApi = ApiBlueprint.make({
  params: defineParams =>
    defineParams({
      api: gitlabRepoApiRef,
      deps: { discoveryApi: discoveryApiRef, fetchApi: fetchApiRef },
      factory: deps => new GitlabRepoClient(deps),
    }),
});

const gitlabEntityContent = EntityContentBlueprint.make({
  params: {
    // The backend links to this path, see `toTabUrl` in ide/proxy.ts.
    path: '/gitlab',
    title: 'GitLab',
    group: 'development',
    filter: entity =>
      entity.kind.toLocaleLowerCase('en-US') === 'system' &&
      Boolean(entity.metadata.annotations?.[GITLAB_PROJECT_ANNOTATION]),
    loader: () => import('./components/GitlabTab').then(m => <m.GitlabTab />),
  },
});

export const gitlabRepoPlugin = createFrontendPlugin({
  pluginId: 'gitlab-repo',
  info: { packageJson: () => import('../package.json') },
  extensions: [gitlabRepoApi, gitlabEntityContent],
});

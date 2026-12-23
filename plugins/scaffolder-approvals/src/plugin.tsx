import {
  ApiBlueprint,
  createFrontendPlugin,
  discoveryApiRef,
  fetchApiRef,
  PageBlueprint,
} from '@backstage/frontend-plugin-api';
import { scaffolderTemplateOutputsBlueprint } from '@backstage/plugin-scaffolder-react/alpha';
import ApprovalsIcon from '@material-ui/icons/PlaylistAddCheck';
import { lazy, Suspense } from 'react';
import { z } from 'zod/v4';
import { ApprovalsClient, approvalsApiRef } from './api';
import { requestRouteRef, rootRouteRef } from './routes';

const approvalsApi = ApiBlueprint.make({
  params: defineParams =>
    defineParams({
      api: approvalsApiRef,
      deps: { discoveryApi: discoveryApiRef, fetchApi: fetchApiRef },
      factory: deps => new ApprovalsClient(deps),
    }),
});

const approvalsPage = PageBlueprint.make({
  params: {
    path: '/approvals',
    title: 'Approvals',
    icon: <ApprovalsIcon fontSize="inherit" />,
    routeRef: rootRouteRef,
    loader: () =>
      import('./components/ApprovalsPage').then(m => <m.ApprovalsPage />),
  },
});

const LazyTaskApprovals = lazy(() =>
  import('./components/TaskApprovals').then(m => ({
    default: m.TaskApprovals,
  })),
);

/** Shows who has to approve on the page of a running task. */
const taskApprovals = scaffolderTemplateOutputsBlueprint.makeWithOverrides({
  name: 'task-approvals',
  configSchema: {
    // The templates that have an `approval:wait` step.
    templateRefs: z
      .array(z.string())
      .default(['template:default/helm-values-change']),
  },
  factory(originalFactory, { config }) {
    return originalFactory({
      templateRefs: config.templateRefs,
      component: props => (
        <Suspense fallback={null}>
          <LazyTaskApprovals {...props} />
        </Suspense>
      ),
    });
  },
});

export const scaffolderApprovalsPlugin = createFrontendPlugin({
  pluginId: 'scaffolder-approvals',
  title: 'Approvals',
  icon: <ApprovalsIcon fontSize="inherit" />,
  info: { packageJson: () => import('../package.json') },
  routes: { root: rootRouteRef, request: requestRouteRef },
  extensions: [approvalsApi, approvalsPage, taskApprovals],
});

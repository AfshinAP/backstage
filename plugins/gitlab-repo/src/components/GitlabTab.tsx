import { stringifyEntityRef } from '@backstage/catalog-model';
import {
  Progress,
  useApi,
  useAppSearchParams,
} from '@backstage/frontend-plugin-api';
import { useEntity } from '@backstage/plugin-catalog-react';
import {
  Alert,
  Badge,
  ButtonLink,
  Flex,
  Tab,
  TabList,
  TabPanel,
  Tabs,
} from '@backstage/ui';
import { useEffect, useState } from 'react';
import useAsync from 'react-use/esm/useAsync';
import { gitlabRepoApiRef } from '../api';
import { CodeView } from './CodeView';
import { MergeRequests } from './MergeRequests';

export const GitlabTab = () => {
  const systemRef = stringifyEntityRef(useEntity().entity);
  const api = useApi(gitlabRepoApiRef);
  const [params, setParams] = useAppSearchParams();
  const view = params.get('view') ?? 'code';
  const tab = view === 'code' || view === 'project' ? 'code' : 'merge-requests';

  const repo = useAsync(() => api.getRepository(systemRef), [api, systemRef]);

  // The IDE is loaded when it is first shown, and then kept, so that switching
  // to the merge requests does not lose open files.
  const [codeOpened, setCodeOpened] = useState(false);
  useEffect(() => {
    if (view === 'code') setCodeOpened(true);
  }, [view]);

  // "Go to project" in the IDE arrives here, see `toTabUrl` in the backend.
  const projectUrl = view === 'project' ? repo.value?.webUrl : undefined;
  useEffect(() => {
    if (projectUrl) window.location.replace(projectUrl);
  }, [projectUrl]);

  if (repo.error) {
    return (
      <Alert
        status="danger"
        icon
        title="The repository is not available"
        description={repo.error.message}
      />
    );
  }
  if (!repo.value || projectUrl) return <Progress />;

  const { projectPath, webUrl, can } = repo.value;
  return (
    <Flex direction="column" gap="4">
      <Flex align="center" gap="2">
        <ButtonLink
          href={webUrl}
          target="_blank"
          rel="noopener noreferrer"
          variant="tertiary"
        >
          {`Open ${projectPath} in GitLab`}
        </ButtonLink>
        {!can.update && <Badge>Read-only</Badge>}
      </Flex>
      <Tabs
        selectedKey={tab}
        onSelectionChange={key => {
          if (key !== tab) setParams({ view: String(key) });
        }}
      >
        <TabList>
          <Tab id="code">Code</Tab>
          <Tab id="merge-requests">Merge requests</Tab>
        </TabList>
        <TabPanel
          id="code"
          shouldForceMount
          style={{ display: tab === 'code' ? undefined : 'none' }}
        >
          {codeOpened && (
            <CodeView
              key={systemRef}
              systemRef={systemRef}
              repository={repo.value}
            />
          )}
        </TabPanel>
        <TabPanel id="merge-requests">
          <MergeRequests repository={repo.value} />
        </TabPanel>
      </Tabs>
    </Flex>
  );
};

import {
  identityApiRef,
  Progress,
  useApi,
} from '@backstage/frontend-plugin-api';
import { Alert, Button, Flex } from '@backstage/ui';
import type { WebIde } from '@gitlab/web-ide';
import type { RepositoryInfo } from '@internal/backstage-plugin-gitlab-repo-common';
import { useEffect, useRef, useState } from 'react';
import { gitlabRepoApiRef } from '../api';

/** Well within the hour that a Backstage token lasts. */
const RENEW_INTERVAL_MS = 5 * 60_000;

/** GitLab's Web IDE, connected to the backend instead of to GitLab. */
export const CodeView = (props: {
  systemRef: string;
  repository: RepositoryInfo;
}) => {
  const { systemRef } = props;
  const { projectPath, defaultBranch } = props.repository;
  const api = useApi(gitlabRepoApiRef);
  const identityApi = useApi(identityApiRef);
  const container = useRef<HTMLDivElement>(null);
  const [state, setState] = useState<'loading' | 'ready' | Error>('loading');
  const [renewError, setRenewError] = useState<Error>();

  useEffect(() => {
    let active = true;
    let ide: WebIde | undefined;
    let token: string | undefined;

    const close = () => {
      ide?.dispose();
      // It would expire by itself, so a failure does not matter.
      if (token) api.closeIdeSession(systemRef, token).catch(() => {});
    };

    const open = async () => {
      const [{ start }, urls, session, identity] = await Promise.all([
        import('@gitlab/web-ide'),
        api.getIdeUrls(systemRef),
        api.openIdeSession(systemRef),
        identityApi.getBackstageIdentity(),
      ]);
      token = session.token;
      if (!active || !container.current) {
        close();
        return;
      }
      ide = await start(container.current, {
        ...urls,
        embedderOriginUrl: window.location.origin,
        crossOriginExtensionHost: false,
        projectPath,
        ref: defaultBranch,
        // Not a GitLab token. It only works with our backend.
        auth: { type: 'token', token },
        username: identity.userEntityRef.split('/').pop(),
        links: {
          feedbackIssue:
            'https://gitlab.com/gitlab-org/gitlab-web-ide/-/issues',
          userPreferences: urls.gitlabUrl,
          signIn: urls.gitlabUrl,
        },
        featureFlags: { additionalSourceControlOperations: true },
        extensionMarketplaceSettings: { enabled: false },
        codeSuggestionsEnabled: false,
        telemetryEnabled: false,
      });
      if (!active) {
        close();
        return;
      }
      await ide.ready;
      if (active) setState('ready');
    };
    open().catch(error => {
      if (active) setState(error);
    });

    const renew = () => {
      if (!token) return;
      api.openIdeSession(systemRef, token).then(
        () => active && setRenewError(undefined),
        error => active && setRenewError(error),
      );
    };
    const timer = setInterval(renew, RENEW_INTERVAL_MS);
    // Timers do not run while the computer is asleep.
    const onVisible = () => {
      if (document.visibilityState === 'visible') renew();
    };
    document.addEventListener('visibilitychange', onVisible);

    return () => {
      active = false;
      clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
      close();
    };
  }, [api, identityApi, systemRef, projectPath, defaultBranch]);

  return (
    <Flex direction="column" gap="2">
      {state instanceof Error && (
        <Alert
          status="danger"
          icon
          title="The Web IDE could not be started"
          description={state.message}
        />
      )}
      {renewError && (
        <Alert
          status="warning"
          icon
          title="The connection to Backstage was lost, so commits may fail"
          description={`Keep this page open to keep your changes. ${renewError.message}`}
        />
      )}
      {state === 'loading' && <Progress />}
      <Flex justify="end">
        <Button
          variant="secondary"
          isDisabled={state !== 'ready'}
          onPress={() => container.current?.requestFullscreen()}
        >
          Full screen
        </Button>
      </Flex>
      <div
        ref={container}
        data-testid="web-ide"
        style={{
          position: 'relative',
          height: 'calc(100vh - 280px)',
          minHeight: 500,
          display: state instanceof Error ? 'none' : undefined,
        }}
      />
    </Flex>
  );
};

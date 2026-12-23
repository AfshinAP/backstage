import { Progress, toastApiRef, useApi } from '@backstage/frontend-plugin-api';
import {
  Alert,
  Badge,
  Button,
  ButtonLink,
  Dialog,
  DialogBody,
  DialogFooter,
  DialogHeader,
  Flex,
  Text,
} from '@backstage/ui';
import type {
  MergeRequestDetail,
  RepositoryInfo,
} from '@internal/backstage-plugin-gitlab-repo-common';
import { useCallback, useEffect, useState } from 'react';
import { gitlabRepoApiRef } from '../api';
import { FileDiff } from './FileDiff';
import { getBlocker, isChecking } from './mergeStatus';

const POLL_INTERVAL_MS = 3000;

export const MergeRequestDetails = (props: {
  iid: number;
  repository: RepositoryInfo;
  onBack: () => void;
}) => {
  const { iid, onBack } = props;
  const { systemRef, can } = props.repository;
  const api = useApi(gitlabRepoApiRef);
  const toastApi = useApi(toastApiRef);
  const [mr, setMr] = useState<MergeRequestDetail>();
  const [error, setError] = useState<Error>();
  const [isConfirming, setConfirming] = useState(false);
  const [isMerging, setMerging] = useState(false);

  // The last result stays visible while it is loaded again.
  const load = useCallback(
    () => api.getMergeRequest(systemRef, iid).then(setMr),
    [api, systemRef, iid],
  );
  useEffect(() => {
    load().catch(setError);
  }, [load]);
  useEffect(() => {
    if (!mr || !isChecking(mr)) return undefined;
    const timer = setTimeout(() => load().catch(setError), POLL_INTERVAL_MS);
    return () => clearTimeout(timer);
  }, [mr, load]);

  const refresh = () => {
    setError(undefined);
    load().catch(setError);
  };
  const merge = async (sha: string) => {
    setMerging(true);
    setError(undefined);
    try {
      await api.mergeMergeRequest(systemRef, iid, sha);
      toastApi.post({ title: `Merged !${iid}`, status: 'success' });
    } catch (e) {
      setError(e as Error);
    }
    // Also after a failure, which often means that something has changed.
    await load().catch(setError);
    setMerging(false);
    setConfirming(false);
  };

  const errorAlert = error && (
    <Alert
      status="danger"
      icon
      title="Something went wrong"
      description={error.message}
    />
  );
  if (!mr) return errorAlert || <Progress />;

  const blocker = getBlocker(mr);
  return (
    <Flex direction="column" gap="4">
      <Flex gap="2">
        <Button variant="tertiary" onPress={onBack}>
          Back to the list
        </Button>
        <Button variant="tertiary" onPress={refresh}>
          Refresh
        </Button>
        <ButtonLink
          href={mr.webUrl}
          target="_blank"
          rel="noopener noreferrer"
          variant="tertiary"
        >
          Discuss in GitLab
        </ButtonLink>
      </Flex>
      <Flex align="center" gap="2">
        <Text as="h2" variant="title-small">
          {`${mr.title} (!${mr.iid})`}
        </Text>
        <Badge>{mr.state}</Badge>
      </Flex>
      <Text color="secondary">{`${mr.sourceBranch} → ${mr.targetBranch}`}</Text>
      {mr.description && (
        <Text style={{ whiteSpace: 'pre-wrap' }}>{mr.description}</Text>
      )}
      {mr.pipeline && <Text>{`Pipeline: ${mr.pipeline.status}`}</Text>}
      {mr.approvals &&
        (mr.approvals.required > 0 || mr.approvals.approvedBy.length > 0) && (
          <Text>
            {`Approvals: ${mr.approvals.approvedBy.join(', ') || 'none'}, ${
              mr.approvals.left
            } more needed`}
          </Text>
        )}
      {errorAlert}
      {mr.state === 'opened' && blocker && (
        <Alert status="info" icon title={blocker} />
      )}
      {mr.state === 'opened' && can.merge && (
        <Flex>
          <Button
            isDisabled={Boolean(blocker)}
            onPress={() => setConfirming(true)}
          >
            Merge
          </Button>
        </Flex>
      )}
      <Dialog isOpen={isConfirming} onOpenChange={setConfirming}>
        <DialogHeader>{`Merge !${mr.iid}?`}</DialogHeader>
        <DialogBody>
          <Text>
            {`This merges ${mr.sourceBranch} into ${mr.targetBranch}. It cannot be undone here.`}
          </Text>
        </DialogBody>
        <DialogFooter>
          <Button isPending={isMerging} onPress={() => merge(mr.sha)}>
            Merge now
          </Button>
          <Button variant="secondary" onPress={() => setConfirming(false)}>
            Cancel
          </Button>
        </DialogFooter>
      </Dialog>
      <Text as="h3" variant="title-x-small">
        Changes
      </Text>
      {mr.changesTruncated && (
        <Alert
          status="warning"
          icon
          title={`Only the first ${mr.changes.length} files are shown. See all of them in GitLab`}
        />
      )}
      {mr.changes.map(change => (
        <FileDiff key={`${change.oldPath}:${change.newPath}`} change={change} />
      ))}
    </Flex>
  );
};

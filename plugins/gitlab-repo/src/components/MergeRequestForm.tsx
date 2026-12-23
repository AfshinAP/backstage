import { useApi } from '@backstage/frontend-plugin-api';
import {
  Alert,
  Button,
  Checkbox,
  Flex,
  Select,
  TextAreaField,
  TextField,
} from '@backstage/ui';
import type { RepositoryInfo } from '@internal/backstage-plugin-gitlab-repo-common';
import { useState } from 'react';
import useAsync from 'react-use/esm/useAsync';
import useAsyncFn from 'react-use/esm/useAsyncFn';
import { gitlabRepoApiRef } from '../api';

export const MergeRequestForm = (props: {
  repository: RepositoryInfo;
  initialSource: string;
  initialTarget: string;
  onCancel: () => void;
  onCreated: (iid: number) => void;
}) => {
  const { onCancel, onCreated } = props;
  const { systemRef, can } = props.repository;
  const api = useApi(gitlabRepoApiRef);
  const [sourceBranch, setSource] = useState(props.initialSource);
  const [targetBranch, setTarget] = useState(props.initialTarget);
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [removeSourceBranch, setRemove] = useState(true);

  const branches = useAsync(
    () => api.listBranches(systemRef),
    [api, systemRef],
  );
  const [creation, create] = useAsyncFn(async () => {
    const { iid } = await api.createMergeRequest(systemRef, {
      sourceBranch,
      targetBranch,
      title,
      description,
      removeSourceBranch,
    });
    onCreated(iid);
  }, [
    api,
    systemRef,
    sourceBranch,
    targetBranch,
    title,
    description,
    removeSourceBranch,
    onCreated,
  ]);

  if (!can.update) {
    return (
      <Alert
        status="warning"
        icon
        title="You are not allowed to create merge requests here"
      />
    );
  }

  // Large repositories return the first branches only, so the branches that
  // the Web IDE asked for are added.
  const names = new Set(
    [
      props.initialSource,
      props.initialTarget,
      ...(branches.value ?? []).map(b => b.name),
    ].filter(Boolean),
  );
  const options = [...names].map(name => ({ value: name, label: name }));
  const error = branches.error ?? creation.error;
  const isSame = Boolean(sourceBranch) && sourceBranch === targetBranch;

  return (
    <Flex direction="column" gap="4" style={{ maxWidth: 720 }}>
      <Select
        label="Source branch"
        isRequired
        searchable
        options={options}
        value={sourceBranch || null}
        onChange={value => setSource(String(value ?? ''))}
      />
      <Select
        label="Target branch"
        isRequired
        searchable
        options={options}
        value={targetBranch || null}
        onChange={value => setTarget(String(value ?? ''))}
      />
      <TextField label="Title" isRequired value={title} onChange={setTitle} />
      <TextAreaField
        label="Description"
        rows={6}
        value={description}
        onChange={setDescription}
      />
      <Checkbox isSelected={removeSourceBranch} onChange={setRemove}>
        Delete the source branch after merging
      </Checkbox>
      {isSame && (
        <Alert status="warning" icon title="Choose two different branches" />
      )}
      {error && (
        <Alert
          status="danger"
          icon
          title={
            creation.error
              ? 'The merge request was not created'
              : 'Could not load the branches'
          }
          description={error.message}
        />
      )}
      <Flex gap="2">
        <Button
          isPending={creation.loading}
          isDisabled={!sourceBranch || !targetBranch || !title.trim() || isSame}
          onPress={() => create()}
        >
          Create merge request
        </Button>
        <Button variant="secondary" onPress={onCancel}>
          Cancel
        </Button>
      </Flex>
    </Flex>
  );
};

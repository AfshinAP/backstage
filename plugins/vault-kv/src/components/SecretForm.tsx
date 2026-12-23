import { Progress, useApi } from '@backstage/frontend-plugin-api';
import { Alert, Button, Flex, Switch, Text, TextField } from '@backstage/ui';
import {
  isFolder,
  type SecretData,
  validatePath,
  type VaultInfo,
} from '@internal/backstage-plugin-vault-kv-common';
import { useState } from 'react';
import useAsyncFn from 'react-use/esm/useAsyncFn';
import useAsyncRetry from 'react-use/esm/useAsyncRetry';
import useBeforeUnload from 'react-use/esm/useBeforeUnload';
import { vaultKvApiRef } from '../api';
import { ConfirmDialog } from './ConfirmDialog';
import { JsonEditor } from './JsonEditor';
import { KeyValueEditor } from './KeyValueEditor';
import { LoadError } from './LoadError';
import {
  formatJson,
  hasOnlyText,
  parseJson,
  parseRows,
  toRows,
} from './secretData';

export type Current = {
  path: string;
  currentVersion: number;
  data: SecretData;
};

/** `current` is missing for a new secret. */
export type SaveSecret = (
  path: string,
  data: SecretData,
  current?: Current,
) => Promise<void>;

/** Input that was entered before, and is not in Vault yet. */
export type SecretDraft = {
  path: string;
  data: SecretData;
  currentVersion?: number;
};

type SaveProps = {
  onSave: SaveSecret;
  saveLabel?: string;
  draft?: SecretDraft;
};

const Form = (
  props: SaveProps & {
    info: VaultInfo;
    /** The folder for a new secret. */
    folder?: string;
    current?: Current;
    onSaved: (path: string) => void;
    onCancel: () => void;
    onReload?: () => void;
  },
) => {
  const { info, folder = '', current, onSaved, onCancel, onReload } = props;
  const { onSave, saveLabel, draft } = props;

  const [initialData] = useState<SecretData>(current?.data ?? {});
  const [startData] = useState<SecretData>(draft?.data ?? initialData);
  const startName = draft && !current ? draft.path : '';
  const [name, setName] = useState(startName);
  const [isJson, setIsJson] = useState(!hasOnlyText(startData));
  const [rows, setRows] = useState(() => toRows(startData, true));
  const [text, setText] = useState(() => formatJson(startData));
  const [isDiscarding, setIsDiscarding] = useState(false);

  const parsed = isJson ? parseJson(text) : parseRows(rows);
  const { data, problem } = parsed;
  const isDirty =
    name !== startName ||
    !data ||
    JSON.stringify(data) !== JSON.stringify(startData);
  const canSave =
    Boolean(data) &&
    (name !== '' || JSON.stringify(data) !== JSON.stringify(initialData));
  const isOutdated =
    Boolean(draft && current) &&
    draft?.currentVersion !== current?.currentVersion;
  useBeforeUnload(isDirty, 'Your changes are not saved');

  const path = current ? current.path : `${folder}${name}`;
  let nameProblem;
  if (!current && name) {
    nameProblem = isFolder(name)
      ? 'The name must not end with /'
      : validatePath(name);
  }

  const switchEditor = (toJson: boolean) => {
    if (!data) return;
    if (toJson) setText(formatJson(data));
    else setRows(toRows(data, false));
    setIsJson(toJson);
  };

  const [saving, save] = useAsyncFn(async () => {
    if (!data) return;
    await onSave(path, data, current);
    onSaved(path);
  }, [onSave, path, data, current, onSaved]);
  const isConflict = Boolean(current) && saving.error?.name === 'ConflictError';
  const canUseRows = Boolean(data && hasOnlyText(data));

  return (
    <>
      <Flex justify="between" align="center" gap="4">
        <Text variant="title-small" as="h2">
          {current
            ? `Edit ${info.path}${path}`
            : `Create in ${info.path}${folder}`}
        </Text>
        <Switch
          label="JSON"
          isSelected={isJson}
          onChange={switchEditor}
          isDisabled={saving.loading || (isJson ? !canUseRows : !data)}
        />
      </Flex>
      {!current && (
        <TextField
          label="Name"
          description="Use / to put the secret in a folder"
          isRequired
          value={name}
          onChange={setName}
          isDisabled={saving.loading}
        />
      )}
      {nameProblem && <Alert status="warning" icon title={nameProblem} />}
      {isOutdated && (
        <Alert
          status="warning"
          icon
          title="This secret was changed after you drafted your change"
          description="Your draft replaces all of its values, including the new ones. To start from the latest version, remove the draft."
        />
      )}
      {isJson && data && !canUseRows && (
        <Text color="secondary">
          Some values are not text, so this secret can only be edited as JSON.
        </Text>
      )}
      {isJson ? (
        <JsonEditor
          value={text}
          onChange={setText}
          isReadOnly={saving.loading}
        />
      ) : (
        <KeyValueEditor
          rows={rows}
          onChange={setRows}
          isDisabled={saving.loading}
        />
      )}
      {problem && <Alert status="warning" icon title={problem} />}
      {saving.error && (
        <Alert
          status="danger"
          icon
          title={
            isConflict
              ? 'Someone else changed this secret'
              : 'The secret was not saved'
          }
          description={
            isConflict
              ? 'Your changes are still here. Copy what you need before you load the latest version, which replaces them.'
              : saving.error.message
          }
          customActions={
            isConflict && (
              <Button variant="secondary" onPress={onReload}>
                Load latest version
              </Button>
            )
          }
        />
      )}
      <Flex gap="2">
        <Button
          isPending={saving.loading}
          isDisabled={!canSave || (!current && (!name || Boolean(nameProblem)))}
          onPress={() => save()}
        >
          {saveLabel ?? (current ? 'Save as new version' : 'Save')}
        </Button>
        <Button
          variant="secondary"
          isDisabled={saving.loading}
          onPress={() => (isDirty ? setIsDiscarding(true) : onCancel())}
        >
          Cancel
        </Button>
      </Flex>
      {isDiscarding && (
        <ConfirmDialog
          title="Discard your changes?"
          description="Your changes are not saved."
          confirmLabel="Discard"
          cancelLabel="Keep editing"
          onConfirm={onCancel}
          onCancel={() => setIsDiscarding(false)}
        />
      )}
    </>
  );
};

/** Creates a secret in a folder. */
export const CreateSecret = (
  props: SaveProps & {
    info: VaultInfo;
    folder: string;
    onSaved: (path: string) => void;
    onCancel: () => void;
  },
) => <Form {...props} />;

/** Edits the latest version of a secret, which adds a new version. */
export const EditSecret = (
  props: SaveProps & {
    info: VaultInfo;
    path: string;
    onSaved: (path: string) => void;
    onCancel: () => void;
  },
) => {
  const { info, path, onSave, saveLabel, draft, onSaved, onCancel } = props;
  const api = useApi(vaultKvApiRef);
  const current = useAsyncRetry(async (): Promise<Current> => {
    const { currentVersion, versions } = await api.getSecret(
      info.entityRef,
      path,
    );
    const latest = versions.find(entry => entry.version === currentVersion);
    // After the latest version was deleted, editing starts from nothing.
    const data =
      latest?.state === 'available'
        ? (await api.reveal(info.entityRef, path, currentVersion)).data
        : {};
    return { path, currentVersion, data };
  }, [api, info.entityRef, path]);

  if (current.error) {
    return (
      <LoadError
        title="The secret could not be loaded"
        error={current.error}
        onBack={onCancel}
      />
    );
  }
  if (current.loading || !current.value) return <Progress />;
  return (
    <Form
      key={current.value.currentVersion}
      info={info}
      current={current.value}
      onSave={onSave}
      saveLabel={saveLabel}
      draft={draft}
      onSaved={onSaved}
      onCancel={onCancel}
      onReload={current.retry}
    />
  );
};

import { Progress, toastApiRef, useApi } from '@backstage/frontend-plugin-api';
import { Alert, Button, Flex, Text, TextField } from '@backstage/ui';
import {
  isFolder,
  type KvInfo,
  type KvValue,
  MAX_VALUE_BYTES,
  validateKey,
} from '@internal/backstage-plugin-consul-kv-common';
import { useState } from 'react';
import useAsyncFn from 'react-use/esm/useAsyncFn';
import useAsyncRetry from 'react-use/esm/useAsyncRetry';
import useBeforeUnload from 'react-use/esm/useBeforeUnload';
import { consulKvApiRef } from '../api';
import { ConfirmDialog } from './ConfirmDialog';
import { ValueEditor } from './ValueEditor';

/** `modifyIndex` is missing for a new key. */
export type SaveKey = (
  key: string,
  value: string,
  modifyIndex?: number,
) => Promise<void>;

/** Input that was entered before, and is not in Consul yet. */
export type KeyDraft = { key: string; value: string; modifyIndex?: number };

type SaveProps = {
  onSave: SaveKey;
  saveLabel?: string;
  draft?: KeyDraft;
  /** Allows creating empty folders. */
  allowFolders?: boolean;
  /** Defaults to `onClose`, which is also called after saving. */
  onCancel?: () => void;
};

const Form = (
  props: SaveProps & {
    info: KvInfo;
    /** The folder for a new key. */
    folder?: string;
    current?: KvValue;
    onClose: () => void;
    onReload?: () => void;
  },
) => {
  const { current, folder = '', onClose, onReload } = props;
  const { onSave, saveLabel = 'Save', draft, allowFolders = true } = props;
  const { onCancel = onClose } = props;
  const { entityRef, prefix, can } = props.info;
  const api = useApi(consulKvApiRef);
  const toastApi = useApi(toastApiRef);

  // Editors only know \n, so Windows line endings are put back when saving.
  const initial = current?.value ?? '';
  const hasCrlf = initial.includes('\r\n');
  const initialText = initial.replace(/\r\n/g, '\n');
  const startName = draft && !current ? draft.key : '';
  const startText = draft ? draft.value.replace(/\r\n/g, '\n') : initialText;

  const [name, setName] = useState(startName);
  const [text, setText] = useState(startText);
  const [dialog, setDialog] = useState<'delete' | 'discard'>();

  const key = current ? current.key : `${folder}${name}`;
  const newFolder = !current && isFolder(name);
  const isBinary = Boolean(current) && current?.value === undefined;
  const canEdit = current ? can.update && !isBinary : can.create;
  const canSave = current ? text !== initialText : Boolean(name || text);
  const isDirty = name !== startName || text !== startText;
  const isOutdated =
    Boolean(draft && current) && draft?.modifyIndex !== current?.modifyIndex;
  useBeforeUnload(isDirty, 'Your changes are not saved');

  const value = hasCrlf ? text.replace(/\n/g, '\r\n') : text;
  let nameProblem;
  if (!current && name) {
    nameProblem =
      newFolder && !allowFolders
        ? 'The name must not end with /'
        : validateKey(name);
  }
  const isTooLarge =
    !newFolder && new TextEncoder().encode(value).length > MAX_VALUE_BYTES;

  const [saving, save] = useAsyncFn(async () => {
    await onSave(key, newFolder ? '' : value, current?.modifyIndex);
    onClose();
  }, [onSave, key, value, current, newFolder, onClose]);
  const isConflict = Boolean(current) && saving.error?.name === 'ConflictError';

  const remove = async () => {
    if (!current) return;
    await api.deleteKey(entityRef, key, current.modifyIndex);
    toastApi.post({ title: `Deleted ${key}`, timeout: 5000 });
    onClose();
  };

  return (
    <>
      <Text variant="title-small" as="h2">
        {current ? `${prefix}${key}` : `Create in ${prefix}${folder}`}
      </Text>
      {!current && (
        <TextField
          label={allowFolders ? 'Key or folder' : 'Key'}
          description={
            allowFolders
              ? 'To create a folder, end the name with /'
              : 'Use / to put the key in a folder'
          }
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
          title="This key was changed after you drafted your change"
          description={`The value in Consul is now: ${initialText.slice(
            0,
            1000,
          )}`}
        />
      )}
      {isBinary && (
        <Alert
          status="info"
          icon
          title="This value is not text, so it cannot be shown or edited here"
        />
      )}
      {!isBinary && !newFolder && (
        <ValueEditor
          value={text}
          onChange={setText}
          isReadOnly={!canEdit || saving.loading}
        />
      )}
      {isTooLarge && (
        <Alert
          status="warning"
          icon
          title={`Consul values can have at most ${MAX_VALUE_BYTES / 1024} KB`}
        />
      )}
      {saving.error && (
        <Alert
          status="danger"
          icon
          title={
            isConflict
              ? 'Someone else changed this key'
              : 'The key was not saved'
          }
          description={
            isConflict
              ? 'Your text is still here. Copy what you need before you load the latest version, which replaces it.'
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
      <Flex justify="between">
        <Flex gap="2">
          {canEdit && (
            <Button
              isPending={saving.loading}
              isDisabled={
                !canSave ||
                isTooLarge ||
                (!current && (!name || Boolean(nameProblem)))
              }
              onPress={() => save()}
            >
              {saveLabel}
            </Button>
          )}
          <Button
            variant="secondary"
            isDisabled={saving.loading}
            onPress={() => (isDirty ? setDialog('discard') : onCancel())}
          >
            {canEdit ? 'Cancel' : 'Back'}
          </Button>
        </Flex>
        {current && can.delete && (
          <Button
            destructive
            isDisabled={saving.loading}
            onPress={() => setDialog('delete')}
          >
            Delete
          </Button>
        )}
      </Flex>
      {dialog === 'delete' && (
        <ConfirmDialog
          title="Delete this key?"
          description={`${prefix}${key} will be deleted. This cannot be undone.`}
          confirmLabel="Delete key"
          onConfirm={remove}
          onCancel={() => setDialog(undefined)}
        />
      )}
      {dialog === 'discard' && (
        <ConfirmDialog
          title="Discard your changes?"
          description="Your changes are not saved."
          confirmLabel="Discard"
          cancelLabel="Keep editing"
          onConfirm={onCancel}
          onCancel={() => setDialog(undefined)}
        />
      )}
    </>
  );
};

type Props = SaveProps & { info: KvInfo; onClose: () => void } & (
    | { keyName: string }
    | { folder: string }
  );

/** Creates a key in a folder, or shows and changes an existing key. */
export const KeyForm = (props: Props) => {
  const { info, onClose, onSave, saveLabel, draft, allowFolders } = props;
  const { onCancel = onClose } = props;
  const saveProps = { onSave, saveLabel, draft, allowFolders, onCancel };
  const api = useApi(consulKvApiRef);
  const keyName = 'keyName' in props ? props.keyName : undefined;
  const current = useAsyncRetry(
    async () => keyName && api.getValue(info.entityRef, keyName),
    [api, info.entityRef, keyName],
  );

  if (current.error) {
    return (
      <>
        <Alert
          status="danger"
          icon
          title="The key could not be loaded"
          description={current.error.message}
        />
        <Flex>
          <Button variant="secondary" onPress={onCancel}>
            Back
          </Button>
        </Flex>
      </>
    );
  }
  if (current.loading) return <Progress />;
  if ('folder' in props) {
    return (
      <Form
        {...saveProps}
        info={info}
        folder={props.folder}
        onClose={onClose}
      />
    );
  }
  if (!current.value) return null;
  return (
    <Form
      {...saveProps}
      key={current.value.modifyIndex}
      info={info}
      current={current.value}
      onClose={onClose}
      onReload={current.retry}
    />
  );
};

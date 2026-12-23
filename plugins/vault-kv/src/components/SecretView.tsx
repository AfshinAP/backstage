import { Progress, toastApiRef, useApi } from '@backstage/frontend-plugin-api';
import { Alert, Badge, Button, Flex, Text } from '@backstage/ui';
import type { VaultInfo } from '@internal/backstage-plugin-vault-kv-common';
import { type ComponentProps, useState } from 'react';
import useAsyncRetry from 'react-use/esm/useAsyncRetry';
import { vaultKvApiRef } from '../api';
import { ConfirmDialog } from './ConfirmDialog';
import { LoadError } from './LoadError';
import { SecretValues } from './SecretValues';
import { VersionDiff } from './VersionDiff';
import { type HistoryAction, VersionHistory } from './VersionHistory';

type Confirmation = Pick<
  ComponentProps<typeof ConfirmDialog>,
  'title' | 'description' | 'confirmLabel' | 'isDestructive'
> & {
  /** Shown when it has worked. */
  message: string;
  run: () => Promise<void>;
  isSecretGone?: boolean;
};

/** One version of a secret, and its history. */
export const SecretView = (props: {
  info: VaultInfo;
  path: string;
  /** Defaults to the latest version. */
  version?: number;
  onOpenVersion: (version?: number) => void;
  onEdit: () => void;
  onClose: () => void;
}) => {
  const { info, path, onOpenVersion, onEdit, onClose } = props;
  const { entityRef, can } = info;
  const api = useApi(vaultKvApiRef);
  const toastApi = useApi(toastApiRef);
  const [confirmation, setConfirmation] = useState<Confirmation>();
  const [compared, setCompared] = useState<number>();
  const secret = useAsyncRetry(
    () => api.getSecret(entityRef, path),
    [api, entityRef, path],
  );

  if (secret.error) {
    return (
      <LoadError
        title="The secret could not be loaded"
        error={secret.error}
        onBack={onClose}
      />
    );
  }
  if (!secret.value) return <Progress />;

  if (compared !== undefined) {
    return (
      <VersionDiff
        info={info}
        secret={secret.value}
        version={compared}
        onClose={() => setCompared(undefined)}
      />
    );
  }

  const { currentVersion, versions, customMetadata } = secret.value;
  const version = props.version ?? currentVersion;
  const shown = versions.find(entry => entry.version === version);
  const isLatest = version === currentVersion;

  const confirmations = (
    target: number,
  ): Record<Exclude<HistoryAction, 'view' | 'compare'>, Confirmation> => {
    const change = (action: 'delete' | 'undelete' | 'destroy') => () =>
      api.changeVersions(entityRef, action, path, [target]);
    return {
      restore: {
        title: `Restore version ${target}?`,
        description: `Its values are saved as a new version. Version ${currentVersion} stays in the history.`,
        confirmLabel: 'Restore version',
        isDestructive: false,
        message: `Restored version ${target}`,
        run: () => api.restoreVersion(entityRef, path, target, currentVersion),
      },
      delete: {
        title: `Delete version ${target}?`,
        description:
          target === currentVersion
            ? 'This is the latest version, so applications can no longer read the secret. You can undelete it later.'
            : 'You can undelete it later.',
        confirmLabel: 'Delete version',
        message: `Deleted version ${target}`,
        run: change('delete'),
      },
      undelete: {
        title: `Undelete version ${target}?`,
        description: 'Its values can be read again.',
        confirmLabel: 'Undelete version',
        isDestructive: false,
        message: `Undeleted version ${target}`,
        run: change('undelete'),
      },
      destroy: {
        title: `Destroy version ${target}?`,
        description:
          'Its values are removed from Vault for good. This cannot be undone.',
        confirmLabel: 'Destroy version',
        message: `Destroyed version ${target}`,
        run: change('destroy'),
      },
    };
  };

  const confirm = async ({ run, message, isSecretGone }: Confirmation) => {
    await run();
    toastApi.post({ title: message, timeout: 5000 });
    if (isSecretGone) {
      onClose();
      return;
    }
    setConfirmation(undefined);
    onOpenVersion();
    secret.retry();
  };

  return (
    <>
      <Flex justify="between" align="center" gap="4">
        <Flex align="center" gap="2">
          <Text variant="title-small" as="h2">
            {`${info.path}${path}`}
          </Text>
          {shown && <Badge>{`Version ${version}`}</Badge>}
        </Flex>
        <Flex gap="2">
          {can.update && can.reveal && isLatest && (
            <Button onPress={onEdit}>
              {shown?.state === 'available' ? 'Edit' : 'Add new version'}
            </Button>
          )}
          {can.destroy && (
            <Button
              destructive
              onPress={() =>
                setConfirmation({
                  title: 'Destroy this secret?',
                  description: `${info.path}${path} and all of its versions are removed from Vault for good. This cannot be undone.`,
                  confirmLabel: 'Destroy secret',
                  message: `Destroyed ${path}`,
                  run: () => api.destroySecret(entityRef, path),
                  isSecretGone: true,
                })
              }
            >
              Destroy secret
            </Button>
          )}
          <Button variant="secondary" onPress={onClose}>
            Back
          </Button>
        </Flex>
      </Flex>
      {!isLatest && (
        <Alert
          status="info"
          icon
          title="This is not the latest version"
          customActions={
            <Button variant="secondary" onPress={() => onOpenVersion()}>
              Show latest version
            </Button>
          }
        />
      )}
      {shown?.state === 'available' ? (
        <SecretValues key={version} info={info} path={path} version={version} />
      ) : (
        <Alert
          status="warning"
          icon
          title={
            shown
              ? `Version ${version} is ${shown.state}`
              : 'There are no values for this version'
          }
        />
      )}
      {Object.keys(customMetadata).length > 0 && (
        <Flex gap="2" style={{ flexWrap: 'wrap' }}>
          {Object.entries(customMetadata).map(([name, value]) => (
            <Badge key={name}>{`${name}: ${value}`}</Badge>
          ))}
        </Flex>
      )}
      <Text variant="title-x-small" as="h3">
        Version history
      </Text>
      <VersionHistory
        secret={secret.value}
        can={can}
        onAction={(action, target) => {
          if (action === 'view') onOpenVersion(target);
          else if (action === 'compare') setCompared(target);
          else setConfirmation(confirmations(target)[action]);
        }}
      />
      {confirmation && (
        <ConfirmDialog
          title={confirmation.title}
          description={confirmation.description}
          confirmLabel={confirmation.confirmLabel}
          isDestructive={confirmation.isDestructive}
          onConfirm={() => confirm(confirmation)}
          onCancel={() => setConfirmation(undefined)}
        />
      )}
    </>
  );
};

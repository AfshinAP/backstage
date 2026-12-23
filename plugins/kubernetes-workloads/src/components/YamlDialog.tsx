import { CodeSnippet } from '@backstage/core-components';
import { Progress, useApi } from '@backstage/frontend-plugin-api';
import {
  Alert,
  Button,
  Dialog,
  DialogBody,
  DialogFooter,
  DialogHeader,
  Flex,
  Text,
} from '@backstage/ui';
import type { ObjectTarget } from '@internal/backstage-plugin-kubernetes-workloads-common';
import useAsync from 'react-use/esm/useAsync';
import useAsyncFn from 'react-use/esm/useAsyncFn';
import { workloadsApiRef } from '../api';

export type YamlTarget = ObjectTarget & { entityRef: string; kind: string };

const SecretValues = (props: { target: YamlTarget }) => {
  const { entityRef, cluster, name } = props.target;
  const api = useApi(workloadsApiRef);
  const [{ value: secret, error, loading }, reveal] = useAsyncFn(
    () => api.revealSecret(entityRef, { cluster, name }),
    [api, entityRef, cluster, name],
  );
  if (!secret) {
    return (
      <Flex direction="column" gap="3" align="start">
        {error && (
          <Alert
            status="danger"
            icon
            title="The values are not available"
            description={error.message}
          />
        )}
        <Button
          variant="secondary"
          isPending={loading}
          onPress={() => reveal()}
        >
          Reveal values
        </Button>
      </Flex>
    );
  }
  return (
    <Flex direction="column" gap="3" role="group" aria-label="Values">
      {!secret.values.length && <Text>This Secret is empty.</Text>}
      {secret.values.map(({ key, value, bytes }) => (
        <Flex key={key} direction="column" gap="1">
          <Text weight="bold">{key}</Text>
          {value === undefined ? (
            <Text color="secondary">{`${bytes} bytes that are not text`}</Text>
          ) : (
            <pre
              style={{
                margin: 0,
                whiteSpace: 'pre-wrap',
                overflowWrap: 'anywhere',
              }}
            >
              {value}
            </pre>
          )}
        </Flex>
      ))}
    </Flex>
  );
};

export const YamlDialog = (props: {
  target: YamlTarget;
  canReveal: boolean;
  onClose: () => void;
}) => {
  const { target, canReveal, onClose } = props;
  const { entityRef, cluster, apiVersion, plural, name, kind } = target;
  const api = useApi(workloadsApiRef);
  const { value, error } = useAsync(
    () => api.getYaml(entityRef, { cluster, apiVersion, plural, name }),
    [api, entityRef, cluster, apiVersion, plural, name],
  );
  return (
    <Dialog
      isOpen
      width="min(900px, 95vw)"
      height="min(700px, 90vh)"
      onOpenChange={isOpen => !isOpen && onClose()}
    >
      <DialogHeader>{`${kind} ${name}`}</DialogHeader>
      <DialogBody>
        <Flex direction="column" gap="4">
          {error && (
            <Alert
              status="danger"
              icon
              title="The object is not available"
              description={error.message}
            />
          )}
          {!value && !error && <Progress />}
          {value && kind === 'Secret' && canReveal && (
            <SecretValues target={target} />
          )}
          {value && (
            <CodeSnippet
              text={value.yaml}
              language="yaml"
              showLineNumbers
              showCopyCodeButton
            />
          )}
        </Flex>
      </DialogBody>
      <DialogFooter>
        <Button variant="secondary" onPress={onClose}>
          Close
        </Button>
      </DialogFooter>
    </Dialog>
  );
};

import {
  Badge,
  Button,
  Dialog,
  DialogBody,
  DialogFooter,
  DialogHeader,
  Flex,
  Text,
} from '@backstage/ui';
import type {
  ContainerInfo,
  PodInfo,
} from '@internal/backstage-plugin-kubernetes-workloads-common';
import { describePod } from './podStates';

const Container = (props: {
  container: ContainerInfo;
  isInit?: boolean;
  onOpenLogs?: (container: ContainerInfo) => void;
  onOpenTerminal?: (container: ContainerInfo) => void;
}) => {
  const { container, isInit, onOpenLogs, onOpenTerminal } = props;
  const { name, image, status, restarts, isRunning, isReady } = container;
  return (
    <Flex justify="between" align="center" gap="4">
      <Flex direction="column" gap="1" style={{ minWidth: 0 }}>
        <Flex align="center" gap="2">
          <Text weight="bold">{name}</Text>
          <Badge>{status}</Badge>
          {isInit && <Badge>Runs before the others</Badge>}
        </Flex>
        <Text
          variant="body-small"
          color="secondary"
          style={{ overflowWrap: 'anywhere' }}
        >
          {image}
        </Text>
        <Text variant="body-small" color="secondary">
          {`${restarts} restarts`}
          {isRunning && !isReady && ', not ready'}
        </Text>
      </Flex>
      <Flex gap="2" style={{ flexShrink: 0 }}>
        {onOpenLogs && (
          <Button
            variant="secondary"
            aria-label={`Logs of ${name}`}
            onPress={() => onOpenLogs(container)}
          >
            Logs
          </Button>
        )}
        {onOpenTerminal && (
          <Button
            variant="secondary"
            aria-label={`Open terminal in ${name}`}
            isDisabled={!isRunning}
            onPress={() => onOpenTerminal(container)}
          >
            Open terminal
          </Button>
        )}
      </Flex>
    </Flex>
  );
};

export const PodDialog = (props: {
  /** Undefined if the pod does not exist any more. */
  pod?: PodInfo;
  name: string;
  // These are undefined without permission.
  onOpenLogs?: (container: ContainerInfo) => void;
  onOpenTerminal?: (container: ContainerInfo) => void;
  onViewYaml?: () => void;
  onClose: () => void;
}) => {
  const { pod, name, onOpenLogs, onOpenTerminal, onViewYaml, onClose } = props;
  return (
    <Dialog isOpen width={640} onOpenChange={isOpen => !isOpen && onClose()}>
      <DialogHeader>{name}</DialogHeader>
      <DialogBody>
        {pod ? (
          <Flex direction="column" gap="4">
            <Flex direction="column" gap="1">
              <Text>{describePod(pod)}</Text>
              {pod.createdAt && (
                <Text color="secondary">
                  {`Created ${new Date(pod.createdAt).toLocaleString()}`}
                </Text>
              )}
              {pod.node && <Text color="secondary">{`Node ${pod.node}`}</Text>}
            </Flex>
            {pod.initContainers.map(container => (
              <Container
                key={container.name}
                container={container}
                isInit
                onOpenLogs={onOpenLogs}
              />
            ))}
            {pod.containers.map(container => (
              <Container
                key={container.name}
                container={container}
                onOpenLogs={onOpenLogs}
                onOpenTerminal={onOpenTerminal}
              />
            ))}
          </Flex>
        ) : (
          <Text>This pod does not exist any more.</Text>
        )}
      </DialogBody>
      <DialogFooter>
        {pod && onViewYaml && (
          <Button variant="secondary" onPress={onViewYaml}>
            View YAML
          </Button>
        )}
        <Button variant="secondary" onPress={onClose}>
          Close
        </Button>
      </DialogFooter>
    </Dialog>
  );
};

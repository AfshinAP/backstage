import { useApi } from '@backstage/frontend-plugin-api';
import {
  Alert,
  Badge,
  Button,
  Card,
  CardBody,
  CardHeader,
  Flex,
  Text,
} from '@backstage/ui';
import type {
  PodInfo,
  Workload,
} from '@internal/backstage-plugin-kubernetes-workloads-common';
import { useState } from 'react';
import { workloadsApiRef } from '../api';
import { ConfirmDialog } from './ConfirmDialog';
import { PodGrid } from './PodGrid';

export const WorkloadCard = (props: {
  entityRef: string;
  workload: Workload;
  canRestart: boolean;
  /** Undefined without permission. */
  onViewYaml?: () => void;
  onOpenPod: (pod: PodInfo) => void;
  onRestarted: () => void;
}) => {
  const { entityRef, workload, canRestart, onViewYaml } = props;
  const { onOpenPod, onRestarted } = props;
  const { cluster, namespace, kind, name, desired, rollout } = workload;
  const api = useApi(workloadsApiRef);
  const [isAsking, setIsAsking] = useState(false);

  const restart = async () => {
    await api.restart(entityRef, { cluster, kind, name });
    setIsAsking(false);
    onRestarted();
  };

  return (
    <Card aria-label={`${kind} ${name}`} role="group">
      <CardHeader>
        <Flex justify="between" align="center" gap="4">
          <Flex align="center" gap="2" style={{ flexWrap: 'wrap' }}>
            <Text variant="title-x-small" weight="bold">
              {name}
            </Text>
            <Badge>{kind}</Badge>
            <Text variant="body-small" color="secondary">
              {`${cluster} / ${namespace}`}
            </Text>
          </Flex>
          <Flex gap="2">
            {onViewYaml && (
              <Button
                variant="secondary"
                aria-label={`View YAML of ${kind} ${name}`}
                onPress={onViewYaml}
              >
                View YAML
              </Button>
            )}
            {canRestart && (
              <Button
                variant="secondary"
                isDisabled={rollout === 'progressing'}
                onPress={() => setIsAsking(true)}
              >
                Restart
              </Button>
            )}
          </Flex>
        </Flex>
      </CardHeader>
      <CardBody>
        <Flex direction="column" gap="3">
          <div role="status">
            <Text>
              {rollout === 'progressing'
                ? `Replacing pods: ${workload.updated} of ${desired} updated, ${workload.ready} ready`
                : `${workload.ready} of ${desired} ready`}
            </Text>
          </div>
          {rollout === 'stuck' && (
            <Alert
              status="warning"
              icon
              title="The rollout is stuck"
              description="The new pods do not become ready in time. Click a failing pod to see why."
            />
          )}
          <PodGrid pods={workload.pods} onOpen={onOpenPod} />
        </Flex>
      </CardBody>
      {isAsking && (
        <ConfirmDialog
          title={`Restart ${name}?`}
          description={`This replaces all pods of the ${kind} with new ones, step by step according to its update strategy. Open terminals in the old pods will be closed.`}
          confirmLabel="Restart"
          isDestructive={false}
          onConfirm={restart}
          onCancel={() => setIsAsking(false)}
        />
      )}
    </Card>
  );
};

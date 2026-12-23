import { stringifyEntityRef } from '@backstage/catalog-model';
import { Progress, useApi } from '@backstage/frontend-plugin-api';
import { EntityRefLink, useEntity } from '@backstage/plugin-catalog-react';
import { Alert, Card, CardBody, CardHeader, Flex, Text } from '@backstage/ui';
import {
  type ComponentWorkloads,
  type ObjectTarget,
  type PodInfo,
  WORKLOAD_TYPES,
} from '@internal/backstage-plugin-kubernetes-workloads-common';
import { lazy, Suspense, useState } from 'react';
import { workloadsApiRef } from '../api';
import { CliButtons } from './CliButtons';
import type { LogsTarget } from './LogsDialog';
import { ObjectsSection } from './ObjectsSection';
import { PodDialog } from './PodDialog';
import { PodGrid } from './PodGrid';
import type { TerminalSession } from './TerminalDialog';
import { useWorkloads } from './useWorkloads';
import { WorkloadCard } from './WorkloadCard';
import type { YamlTarget } from './YamlDialog';

// These are large and only needed by some.
const TerminalDialog = lazy(() =>
  import('./TerminalDialog').then(m => ({ default: m.TerminalDialog })),
);

const LogsDialog = lazy(() =>
  import('./LogsDialog').then(m => ({ default: m.LogsDialog })),
);
const YamlDialog = lazy(() =>
  import('./YamlDialog').then(m => ({ default: m.YamlDialog })),
);

type OnViewYaml = (object: ObjectTarget & { kind: string }) => void;
type PodId = { entityRef: string; cluster: string; name: string };

const Component = (props: {
  component: ComponentWorkloads;
  onOpenPod: (pod: PodInfo) => void;
  onRestarted: () => void;
  onViewYaml: OnViewYaml;
}) => {
  const { component, onOpenPod, onRestarted, onViewYaml } = props;
  const { entityRef, workloads, otherPods, problems, can } = component;
  return (
    <>
      {problems.map(problem => (
        <Alert
          key={problem}
          status="warning"
          icon
          title="Some workloads are not available"
          description={problem}
        />
      ))}
      {!workloads.length && !otherPods.length && !problems.length && (
        <Text>
          No workloads found. They and their pods need the label from the
          Kubernetes annotation of this component.
        </Text>
      )}
      {workloads.map(workload => (
        <WorkloadCard
          key={`${workload.cluster}/${workload.kind}/${workload.name}`}
          entityRef={entityRef}
          workload={workload}
          canRestart={can.restart}
          onViewYaml={
            can.objects
              ? () =>
                  onViewYaml({
                    ...WORKLOAD_TYPES[workload.kind],
                    cluster: workload.cluster,
                    kind: workload.kind,
                    name: workload.name,
                  })
              : undefined
          }
          onOpenPod={onOpenPod}
          onRestarted={onRestarted}
        />
      ))}
      {otherPods.length > 0 && (
        <Card aria-label="Other pods" role="group">
          <CardHeader>
            <Text variant="title-x-small" weight="bold">
              Other pods
            </Text>
          </CardHeader>
          <CardBody>
            <PodGrid pods={otherPods} onOpen={onOpenPod} />
          </CardBody>
        </Card>
      )}
      {can.objects && (
        <ObjectsSection entityRef={entityRef} onOpen={onViewYaml} />
      )}
    </>
  );
};

const podTarget = ({ entityRef, cluster, name }: PodId) => ({
  entityRef,
  cluster,
  pod: name,
});

const Workloads = (props: { entityRef: string; isSystem: boolean }) => {
  const { entityRef, isSystem } = props;
  const api = useApi(workloadsApiRef);
  const { components, cli = [], error, refresh } = useWorkloads(entityRef);
  const [podId, setPodId] = useState<PodId>();
  const [terminal, setTerminal] = useState<TerminalSession>();
  const [logs, setLogs] = useState<LogsTarget>();
  const [yaml, setYaml] = useState<YamlTarget>();

  const errorAlert = error && (
    <Alert
      status="danger"
      icon
      title={
        components
          ? 'Could not refresh, so this may be out of date'
          : 'The Kubernetes workloads are not available'
      }
      description={error.message}
    />
  );
  if (!components) return errorAlert ?? <Progress />;

  const openComponent = components.find(c => c.entityRef === podId?.entityRef);
  const can = openComponent?.can;
  const openPod = [
    ...(openComponent?.workloads.flatMap(w => w.pods) ?? []),
    ...(openComponent?.otherPods ?? []),
  ].find(pod => pod.cluster === podId?.cluster && pod.name === podId.name);

  return (
    <Flex direction="column" gap="6">
      {errorAlert}
      <CliButtons
        access={cli}
        onOpen={(tool, cluster) =>
          setTerminal({
            title: cli.length > 1 ? `${tool} / ${cluster}` : tool,
            startMessage: `Starting ${tool}. This can take a minute the first time.`,
            connect: () => api.openCli({ entityRef, cluster, tool }),
          })
        }
      />
      {!components.length && (
        <Text>
          No component of this system has Kubernetes workloads that you can see.
        </Text>
      )}
      {components.map(component => (
        <Flex key={component.entityRef} direction="column" gap="3">
          {isSystem && (
            <Text as="h2" variant="title-small">
              <EntityRefLink entityRef={component.entityRef}>
                {component.title}
              </EntityRefLink>
            </Text>
          )}
          <Component
            component={component}
            onOpenPod={({ cluster, name }) =>
              setPodId({ entityRef: component.entityRef, cluster, name })
            }
            onRestarted={refresh}
            onViewYaml={object =>
              setYaml({ ...object, entityRef: component.entityRef })
            }
          />
        </Flex>
      ))}
      {/* Closing logs or YAML leads back to the pod. */}
      {podId && !terminal && !logs && !yaml && (
        <PodDialog
          pod={openPod}
          name={podId.name}
          onOpenLogs={
            can?.logs
              ? ({ name: container, restarts }) =>
                  setLogs({
                    ...podTarget(podId),
                    container,
                    hasPrevious: restarts > 0,
                  })
              : undefined
          }
          onOpenTerminal={
            can?.exec
              ? ({ name: container }) =>
                  setTerminal({
                    title: `${podId.name} / ${container}`,
                    connect: () =>
                      api.openShell({ ...podTarget(podId), container }),
                  })
              : undefined
          }
          onViewYaml={
            can?.objects
              ? () =>
                  setYaml({
                    ...WORKLOAD_TYPES.Pod,
                    entityRef: podId.entityRef,
                    cluster: podId.cluster,
                    kind: 'Pod',
                    name: podId.name,
                  })
              : undefined
          }
          onClose={() => setPodId(undefined)}
        />
      )}
      {terminal && (
        <Suspense fallback={<Progress />}>
          <TerminalDialog
            target={terminal}
            onClose={() => {
              setTerminal(undefined);
              setPodId(undefined);
            }}
          />
        </Suspense>
      )}
      {logs && (
        <Suspense fallback={<Progress />}>
          <LogsDialog target={logs} onClose={() => setLogs(undefined)} />
        </Suspense>
      )}
      {yaml && (
        <Suspense fallback={<Progress />}>
          <YamlDialog
            target={yaml}
            canReveal={
              components.find(c => c.entityRef === yaml.entityRef)?.can
                .reveal ?? false
            }
            onClose={() => setYaml(undefined)}
          />
        </Suspense>
      )}
    </Flex>
  );
};

export const KubernetesTab = () => {
  const { entity } = useEntity();
  const entityRef = stringifyEntityRef(entity);
  // Starts again for another entity, so that no dialog stays open.
  return (
    <Workloads
      key={entityRef}
      entityRef={entityRef}
      isSystem={entity.kind.toLocaleLowerCase('en-US') === 'system'}
    />
  );
};

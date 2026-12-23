import { Progress, useApi } from '@backstage/frontend-plugin-api';
import {
  Accordion,
  AccordionPanel,
  AccordionTrigger,
  Alert,
  Button,
  Flex,
  Text,
} from '@backstage/ui';
import type { ObjectInfo } from '@internal/backstage-plugin-kubernetes-workloads-common';
import { useState } from 'react';
import useAsync from 'react-use/esm/useAsync';
import { workloadsApiRef } from '../api';

type Props = {
  entityRef: string;
  onOpen: (object: ObjectInfo) => void;
};

const Objects = ({ entityRef, onOpen }: Props) => {
  const api = useApi(workloadsApiRef);
  const { value, error } = useAsync(
    () => api.listObjects(entityRef),
    [api, entityRef],
  );
  if (error) {
    return (
      <Alert
        status="danger"
        icon
        title="The objects are not available"
        description={error.message}
      />
    );
  }
  if (!value) return <Progress />;

  const { objects, problems } = value;
  const kinds = [...new Set(objects.map(object => object.kind))];
  const hasClusters = new Set(objects.map(object => object.cluster)).size > 1;
  return (
    <Flex direction="column" gap="4">
      {problems.map(problem => (
        <Alert
          key={problem}
          status="warning"
          icon
          title="Some objects are not available"
          description={problem}
        />
      ))}
      {!objects.length && (
        <Text>
          No other objects found. They need the label from the Kubernetes
          annotation of this component.
        </Text>
      )}
      {kinds.map(kind => (
        <Flex
          key={kind}
          direction="column"
          gap="1"
          role="group"
          aria-label={kind}
        >
          <Text weight="bold">{kind}</Text>
          {objects
            .filter(object => object.kind === kind)
            .map(object => (
              <Flex
                key={`${object.cluster}/${object.apiVersion}/${object.name}`}
                align="center"
                gap="3"
                style={{ flexWrap: 'wrap' }}
              >
                <Button
                  variant="tertiary"
                  size="small"
                  aria-label={`View YAML of ${kind} ${object.name}`}
                  onPress={() => onOpen(object)}
                >
                  {object.name}
                </Button>
                <Text variant="body-small" color="secondary">
                  {[
                    hasClusters && object.cluster,
                    object.createdAt &&
                      `Created ${new Date(object.createdAt).toLocaleString()}`,
                  ]
                    .filter(Boolean)
                    .join(', ')}
                </Text>
              </Flex>
            ))}
        </Flex>
      ))}
    </Flex>
  );
};

/** Closed at first, because the cluster is asked for each type of object. */
export const ObjectsSection = (props: Props) => {
  const [isOpen, setIsOpen] = useState(false);
  return (
    <Accordion isExpanded={isOpen} onExpandedChange={setIsOpen}>
      <AccordionTrigger title="Other objects" />
      <AccordionPanel>{isOpen && <Objects {...props} />}</AccordionPanel>
    </Accordion>
  );
};

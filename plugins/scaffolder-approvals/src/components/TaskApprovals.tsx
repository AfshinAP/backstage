import { useApi, useRouteRef } from '@backstage/frontend-plugin-api';
import type { ScaffolderTaskOutput } from '@backstage/plugin-scaffolder-react';
import { DefaultTemplateOutputs } from '@backstage/plugin-scaffolder-react/alpha';
import {
  Alert,
  Badge,
  ButtonLink,
  Card,
  CardBody,
  CardHeader,
  Flex,
  Text,
} from '@backstage/ui';
import type { ApprovalRequest } from '@internal/backstage-plugin-scaffolder-approvals-common';
import { useEffect, useState } from 'react';
import { useParams } from 'react-router-dom';
import { approvalsApiRef } from '../api';
import { requestRouteRef } from '../routes';
import { ApprovalProgress } from './ApprovalProgress';
import { POLL_INTERVAL_MS, STATUS_LABELS } from './status';

const isDone = (requests: ApprovalRequest[]) =>
  requests.length > 0 && requests.every(({ status }) => status !== 'pending');

/**
 * Shown on the page of a task, above its normal output. The scaffolder also
 * renders this while the task is running, without an output.
 */
export const TaskApprovals = (props: { output?: ScaffolderTaskOutput }) => {
  const { output } = props;
  const { taskId } = useParams();
  const api = useApi(approvalsApiRef);
  const requestRoute = useRouteRef(requestRouteRef);
  const [requests, setRequests] = useState<ApprovalRequest[]>([]);
  const [error, setError] = useState<Error>();

  const hasOutput = Boolean(output);
  useEffect(() => {
    if (!taskId) return undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let isCurrent = true;
    const load = async () => {
      let items: ApprovalRequest[] = [];
      try {
        items = await api.listForTask(taskId);
        if (!isCurrent) return;
        setRequests(items);
        setError(undefined);
      } catch (e) {
        if (!isCurrent) return;
        setError(e as Error);
      }
      // The request is only made after the first steps of the task.
      if (!isDone(items) && !hasOutput) {
        timer = setTimeout(load, POLL_INTERVAL_MS);
      }
    };
    load();
    return () => {
      isCurrent = false;
      clearTimeout(timer);
    };
  }, [api, taskId, hasOutput]);

  return (
    <Flex direction="column" gap="4" mb="4">
      {error && (
        <Alert
          status="warning"
          icon
          title="Could not load the approvals"
          description={error.message}
        />
      )}
      {requests.map(request => {
        const href = requestRoute?.({ id: request.id });
        return (
          <Card key={request.id}>
            <CardHeader>
              <Flex align="center" gap="2">
                <Text as="h2" variant="title-x-small">
                  Approvals
                </Text>
                <Badge>{STATUS_LABELS[request.status]}</Badge>
              </Flex>
            </CardHeader>
            <CardBody>
              <Flex direction="column" gap="3">
                <ApprovalProgress request={request} />
                {href && (
                  <Flex>
                    <ButtonLink href={href} variant="secondary">
                      {request.canDecide
                        ? 'Review and decide'
                        : 'Show the changes'}
                    </ButtonLink>
                  </Flex>
                )}
              </Flex>
            </CardBody>
          </Card>
        );
      })}
      <DefaultTemplateOutputs output={output} />
    </Flex>
  );
};

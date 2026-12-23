import {
  Progress,
  toastApiRef,
  useApi,
  useRouteRef,
} from '@backstage/frontend-plugin-api';
import { EntityRefLink } from '@backstage/plugin-catalog-react';
import {
  Alert,
  Badge,
  Button,
  ButtonLink,
  Card,
  CardBody,
  CardHeader,
  Container,
  Flex,
  Text,
  TextAreaField,
} from '@backstage/ui';
import type { ApprovalRequestDetails } from '@internal/backstage-plugin-scaffolder-approvals-common';
import { ChangeDiffView } from '@internal/backstage-plugin-scaffolder-approvals-react';
import { useCallback, useEffect, useState } from 'react';
import { useParams } from 'react-router-dom';
import { approvalsApiRef } from '../api';
import { rootRouteRef } from '../routes';
import { ApprovalProgress } from './ApprovalProgress';
import { POLL_INTERVAL_MS, STATUS_LABELS } from './status';

const DecisionForm = (props: {
  onDecide: (
    decision: 'approve' | 'reject',
    comment: string,
  ) => Promise<unknown>;
}) => {
  const [comment, setComment] = useState('');
  const [pending, setPending] = useState<'approve' | 'reject'>();
  const decide = async (decision: 'approve' | 'reject') => {
    setPending(decision);
    await props.onDecide(decision, comment);
    setPending(undefined);
  };
  return (
    <Card>
      <CardHeader>
        <Text as="h2" variant="title-x-small">
          Your decision
        </Text>
      </CardHeader>
      <CardBody>
        <Flex direction="column" gap="3">
          <TextAreaField
            label="Comment"
            description="Needed to reject"
            maxLength={2000}
            value={comment}
            onChange={setComment}
          />
          <Flex gap="2">
            <Button
              isPending={pending === 'approve'}
              isDisabled={Boolean(pending)}
              onPress={() => decide('approve')}
            >
              Approve
            </Button>
            <Button
              variant="secondary"
              isPending={pending === 'reject'}
              isDisabled={Boolean(pending) || !comment.trim()}
              onPress={() => decide('reject')}
            >
              Reject
            </Button>
          </Flex>
        </Flex>
      </CardBody>
    </Card>
  );
};

export const RequestDetails = () => {
  const { id = '' } = useParams();
  const api = useApi(approvalsApiRef);
  const toastApi = useApi(toastApiRef);
  const listPath = useRouteRef(rootRouteRef)?.();
  const [request, setRequest] = useState<ApprovalRequestDetails>();
  const [error, setError] = useState<Error>();

  // The last result stays visible while it is loaded again.
  const load = useCallback(
    () =>
      api.get(id).then(value => {
        setRequest(value);
        setError(undefined);
      }, setError),
    [api, id],
  );
  useEffect(() => {
    load();
  }, [load]);
  const isWaiting = request?.status === 'pending';
  useEffect(() => {
    if (!isWaiting) return undefined;
    const timer = setInterval(load, POLL_INTERVAL_MS);
    return () => clearInterval(timer);
  }, [isWaiting, load]);

  const decide = async (decision: 'approve' | 'reject', comment: string) => {
    try {
      await api.decide(id, decision, comment);
      toastApi.post({
        title: decision === 'approve' ? 'Approved' : 'Rejected',
        status: 'success',
      });
    } catch (e) {
      toastApi.post({
        title: 'Your decision was not saved',
        description: (e as Error).message,
        status: 'danger',
      });
    }
    await load();
  };

  return (
    <Container py="4">
      <Flex direction="column" gap="4">
        {listPath && (
          <Flex>
            <ButtonLink href={listPath} variant="tertiary">
              All requests
            </ButtonLink>
          </Flex>
        )}
        {error && (
          <Alert
            status="danger"
            icon
            title="Could not load the request"
            description={error.message}
          />
        )}
        {!request && !error && <Progress />}
        {request && (
          <>
            <Flex align="center" gap="2">
              <Text as="h1" variant="title-small">
                {request.title}
              </Text>
              <Badge>{STATUS_LABELS[request.status]}</Badge>
            </Flex>
            <Text as="p" color="secondary">
              {'Requested by '}
              <EntityRefLink entityRef={request.requestedBy} />
              {` on ${new Date(request.createdAt).toLocaleString()}`}
              {isWaiting &&
                `. Can be approved until ${new Date(
                  request.expiresAt,
                ).toLocaleString()}`}
            </Text>
            <Card>
              <CardHeader>
                <Text as="h2" variant="title-x-small">
                  Approvals
                </Text>
              </CardHeader>
              <CardBody>
                <ApprovalProgress request={request} />
              </CardBody>
            </Card>
            <Text as="h2" variant="title-x-small">
              Changes
            </Text>
            <ChangeDiffView diffs={request.diffs} />
            {request.canDecide && <DecisionForm onDecide={decide} />}
          </>
        )}
      </Flex>
    </Container>
  );
};

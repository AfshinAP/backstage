import { EntityRefLink } from '@backstage/plugin-catalog-react';
import { Badge, Flex, Text } from '@backstage/ui';
import type { ApprovalRequest } from '@internal/backstage-plugin-scaffolder-approvals-common';
import { Fragment } from 'react';

const Links = (props: { refs: string[]; separator: string }) => (
  <>
    {props.refs.map((ref, i) => (
      <Fragment key={ref}>
        {i > 0 && props.separator}
        <EntityRefLink entityRef={ref} />
      </Fragment>
    ))}
  </>
);

/** Shows who has approved, and who is still missing. */
export const ApprovalProgress = (props: { request: ApprovalRequest }) => {
  const { requirements, decisions } = props.request;
  const comments = decisions.filter(({ comment }) => comment);
  return (
    <Flex direction="column" gap="3">
      {requirements.map(({ name, approvers, approvedBy, minApprovals }) => (
        <Flex key={name} direction="column" gap="1">
          <Flex align="center" gap="2">
            <Text weight="bold">{name}</Text>
            <Badge>
              {approvedBy.length >= minApprovals
                ? 'Approved'
                : `${approvedBy.length} of ${minApprovals}`}
            </Badge>
          </Flex>
          <Text as="p" variant="body-small" color="secondary">
            {approvedBy.length > 0 && (
              <>
                {'Approved by '}
                <Links refs={approvedBy} separator=", " />
              </>
            )}
            {approvedBy.length > 0 && approvedBy.length < minApprovals && '. '}
            {approvedBy.length < minApprovals && (
              <>
                {'Needs a member of '}
                <Links refs={approvers} separator=" or " />
              </>
            )}
          </Text>
        </Flex>
      ))}
      {comments.map(({ user, decision, comment }) => (
        <Text key={user} as="p" style={{ whiteSpace: 'pre-wrap' }}>
          <EntityRefLink entityRef={user} />
          {decision === 'reject' ? ' rejected: ' : ' approved: '}
          {comment}
        </Text>
      ))}
    </Flex>
  );
};

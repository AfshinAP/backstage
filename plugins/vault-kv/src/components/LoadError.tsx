import { Alert, Button, Flex } from '@backstage/ui';

export const LoadError = (props: {
  title: string;
  error: Error;
  onBack: () => void;
}) => (
  <>
    <Alert
      status="danger"
      icon
      title={props.title}
      description={props.error.message}
    />
    <Flex>
      <Button variant="secondary" onPress={props.onBack}>
        Back
      </Button>
    </Flex>
  </>
);

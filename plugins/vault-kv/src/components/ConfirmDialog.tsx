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
import useAsyncFn from 'react-use/esm/useAsyncFn';

export const ConfirmDialog = (props: {
  title: string;
  description: string;
  confirmLabel: string;
  cancelLabel?: string;
  /** Set to false for actions that remove nothing. */
  isDestructive?: boolean;
  /** The dialog stays open and shows the error if this fails. */
  onConfirm: () => Promise<void> | void;
  onCancel: () => void;
}) => {
  const { onConfirm, onCancel } = props;
  const [state, confirm] = useAsyncFn(async () => onConfirm(), [onConfirm]);
  return (
    <Dialog
      isOpen
      onOpenChange={isOpen => {
        if (!isOpen && !state.loading) onCancel();
      }}
    >
      <DialogHeader>{props.title}</DialogHeader>
      <DialogBody>
        <Flex direction="column" gap="4">
          <Text>{props.description}</Text>
          {state.error && (
            <Alert
              status="danger"
              icon
              title="That did not work"
              description={state.error.message}
            />
          )}
        </Flex>
      </DialogBody>
      <DialogFooter>
        <Button
          variant="secondary"
          isDisabled={state.loading}
          onPress={onCancel}
        >
          {props.cancelLabel ?? 'Cancel'}
        </Button>
        <Button
          destructive={props.isDestructive ?? true}
          isPending={state.loading}
          onPress={() => confirm()}
        >
          {props.confirmLabel}
        </Button>
      </DialogFooter>
    </Dialog>
  );
};

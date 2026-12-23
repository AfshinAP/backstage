import { Progress } from '@backstage/frontend-plugin-api';
import { Button, Flex, Switch, TextAreaField } from '@backstage/ui';
import { lazy, Suspense, useState } from 'react';
import useCopyToClipboard from 'react-use/esm/useCopyToClipboard';

const CodeEditor = lazy(() =>
  import('./CodeEditor').then(m => ({ default: m.CodeEditor })),
);

/** Works like the value field of Consul's own UI. */
export const ValueEditor = (props: {
  value: string;
  onChange: (value: string) => void;
  isReadOnly: boolean;
}) => {
  const { value, onChange, isReadOnly } = props;
  const [isCode, setIsCode] = useState(true);
  const [copied, copy] = useCopyToClipboard();

  return (
    <Flex direction="column" gap="2">
      <Flex justify="end" align="center" gap="4">
        <Switch label="Code" isSelected={isCode} onChange={setIsCode} />
        <Button variant="secondary" onPress={() => copy(value)}>
          {copied.value === value && !copied.error ? 'Copied' : 'Copy'}
        </Button>
      </Flex>
      {isCode ? (
        <Suspense fallback={<Progress />}>
          <CodeEditor
            value={value}
            onChange={onChange}
            isReadOnly={isReadOnly}
          />
        </Suspense>
      ) : (
        <TextAreaField
          aria-label="Value"
          rows={16}
          value={value}
          onChange={onChange}
          isReadOnly={isReadOnly}
        />
      )}
    </Flex>
  );
};

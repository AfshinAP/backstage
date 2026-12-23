import { Button, Flex, TextAreaField, TextField } from '@backstage/ui';
import { MASK, newRow, type Row } from './secretData';

export const KeyValueEditor = (props: {
  rows: Row[];
  onChange: (rows: Row[]) => void;
  isDisabled: boolean;
}) => {
  const { rows, onChange, isDisabled } = props;
  const change = (id: number, changes: Partial<Row>) =>
    onChange(rows.map(row => (row.id === id ? { ...row, ...changes } : row)));

  return (
    <Flex direction="column" gap="3">
      {rows.map((row, index) => {
        const label = row.name || `row ${index + 1}`;
        return (
          <Flex key={row.id} gap="2" align="start">
            <TextField
              aria-label={`Key ${index + 1}`}
              placeholder="Key"
              value={row.name}
              onChange={name => change(row.id, { name })}
              isDisabled={isDisabled}
              style={{ flex: 1 }}
            />
            {row.isHidden ? (
              <TextField
                aria-label={`Hidden value of ${label}`}
                value={MASK}
                isReadOnly
                style={{ flex: 2 }}
              />
            ) : (
              // Not a single line, which would remove the line breaks of
              // certificates and keys.
              <TextAreaField
                aria-label={`Value ${index + 1}`}
                placeholder="Value"
                rows={Math.min(row.value.split('\n').length, 10)}
                value={row.value}
                onChange={text =>
                  change(row.id, {
                    // Browsers only know \n, so Windows line endings are put
                    // back.
                    value: row.value.includes('\r\n')
                      ? text.replace(/\r?\n/g, '\r\n')
                      : text,
                  })
                }
                isDisabled={isDisabled}
                style={{ flex: 2 }}
              />
            )}
            <Button
              variant="tertiary"
              aria-label={`${row.isHidden ? 'Show' : 'Hide'} ${label}`}
              onPress={() => change(row.id, { isHidden: !row.isHidden })}
            >
              {row.isHidden ? 'Show' : 'Hide'}
            </Button>
            <Button
              variant="tertiary"
              aria-label={`Remove ${label}`}
              isDisabled={isDisabled}
              onPress={() => onChange(rows.filter(({ id }) => id !== row.id))}
            >
              Remove
            </Button>
          </Flex>
        );
      })}
      <Flex>
        <Button
          variant="secondary"
          isDisabled={isDisabled}
          onPress={() => onChange([...rows, newRow()])}
        >
          Add key
        </Button>
      </Flex>
    </Flex>
  );
};

import { useApi } from '@backstage/frontend-plugin-api';
import {
  Alert,
  Button,
  Cell,
  CellText,
  type ColumnConfig,
  Flex,
  Switch,
  Table,
  Text,
} from '@backstage/ui';
import type { VaultInfo } from '@internal/backstage-plugin-vault-kv-common';
import { useState } from 'react';
import useAsync from 'react-use/esm/useAsync';
import useAsyncFn from 'react-use/esm/useAsyncFn';
import useCopyToClipboard from 'react-use/esm/useCopyToClipboard';
import { vaultKvApiRef } from '../api';
import { JsonEditor } from './JsonEditor';
import { formatJson, formatValue, MASK } from './secretData';

type Row = { id: string; value?: string };

/** The keys of one version. Values are only loaded when asked for. */
export const SecretValues = (props: {
  info: VaultInfo;
  path: string;
  version: number;
}) => {
  const { info, path, version } = props;
  const { entityRef, can } = info;
  const api = useApi(vaultKvApiRef);
  const [isShown, setIsShown] = useState(false);
  const [isJson, setIsJson] = useState(false);
  const [copied, copy] = useCopyToClipboard();
  const fields = useAsync(
    () => api.getFields(entityRef, path, version),
    [api, entityRef, path, version],
  );
  const [revealed, reveal] = useAsyncFn(async () => {
    const value = await api.reveal(entityRef, path, version);
    setIsShown(true);
    return value;
  }, [api, entityRef, path, version]);

  const data = isShown ? revealed.value?.data : undefined;
  const names = data ? Object.keys(data) : fields.value?.fields;
  const rows = names?.map(
    (id): Row => ({ id, value: data && formatValue(data[id]) }),
  );

  const columns: ColumnConfig<Row>[] = [
    {
      id: 'key',
      label: 'Key',
      isRowHeader: true,
      cell: ({ id }) => <CellText title={id} />,
    },
    {
      id: 'value',
      label: 'Value',
      cell: ({ value }) => (
        <Cell>
          <Text
            style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}
            color={value === undefined ? 'secondary' : 'primary'}
          >
            {value ?? MASK}
          </Text>
        </Cell>
      ),
    },
  ];
  if (data) {
    columns.push({
      id: 'actions',
      label: 'Actions',
      width: 120,
      cell: ({ id, value = '' }) => (
        <Cell>
          <Button
            variant="tertiary"
            aria-label={`Copy ${id}`}
            onPress={() => copy(value)}
          >
            {copied.value === value && !copied.error ? 'Copied' : 'Copy'}
          </Button>
        </Cell>
      ),
    });
  }

  return (
    <Flex direction="column" gap="2">
      {can.reveal && (
        <Flex justify="end" align="center" gap="4">
          {data && (
            <Switch label="JSON" isSelected={isJson} onChange={setIsJson} />
          )}
          <Button
            variant="secondary"
            isPending={revealed.loading}
            onPress={() => (isShown ? setIsShown(false) : reveal())}
          >
            {isShown ? 'Hide values' : 'Show values'}
          </Button>
        </Flex>
      )}
      {revealed.error && (
        <Alert
          status="danger"
          icon
          title="The values could not be loaded"
          description={revealed.error.message}
        />
      )}
      {data && isJson ? (
        <JsonEditor value={formatJson(data)} isReadOnly />
      ) : (
        <Table
          columnConfig={columns}
          data={rows}
          isPending={fields.loading}
          error={fields.error}
          pagination={{ type: 'none' }}
          emptyState={<Text>This version has no keys</Text>}
        />
      )}
    </Flex>
  );
};

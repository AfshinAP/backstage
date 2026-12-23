import { useApi } from '@backstage/frontend-plugin-api';
import {
  type FieldExtensionComponentProps,
  makeFieldSchema,
} from '@backstage/plugin-scaffolder-react';
import { createFormField } from '@backstage/plugin-scaffolder-react/alpha';
import {
  Alert,
  Card,
  CardBody,
  CardHeader,
  Flex,
  Select,
  Switch,
  Text,
  TextField,
} from '@backstage/ui';
import {
  type HelmValue,
  type HelmValuesFile,
  type HelmValuesResponse,
  validateValue,
} from '@internal/backstage-plugin-helm-values-common';
import { useEffect } from 'react';
import useAsync from 'react-use/esm/useAsync';
import { helmValuesApiRef } from '../api';

const fieldSchema = makeFieldSchema({
  output: z => {
    const value = z.union([z.string(), z.number(), z.boolean()]);
    return z.object({
      system: z.string(),
      changes: z.array(
        z.object({
          file: z.string(),
          path: z.array(z.string()),
          oldValue: value.nullable(),
          newValue: value,
        }),
      ),
    });
  },
  uiOptions: z =>
    z.object({
      systemField: z
        .string()
        .optional()
        .describe('Name of the parameter that holds the System entity ref'),
    }),
});

type EditorValue = typeof fieldSchema.TOutput;
type EditorProps = typeof fieldSchema.TProps;
type Change = EditorValue['changes'][number];
type Key = HelmValuesFile['keys'][number];

const isSameKey = (change: Change, file: string, path: string[]) =>
  change.file === file && change.path.join('\0') === path.join('\0');

/** Text that is not a number is kept, so that validation can reject it. */
function parseInput(key: Key, text: string): HelmValue {
  if (key.type !== 'integer' && key.type !== 'number') return text;
  const trimmed = text.trim();
  return trimmed !== '' && Number.isFinite(Number(trimmed))
    ? Number(trimmed)
    : text;
}

const ValueInput = (props: {
  item: Key;
  change?: Change;
  onChange: (value: HelmValue) => void;
}) => {
  const { item, change, onChange } = props;
  const value = change ? change.newValue : item.value;
  const label = item.title ?? item.path.join('.');
  const problem = change && validateValue(item, change.newValue);
  const current =
    item.value === null ? 'Not set' : `Current value: ${item.value}`;
  const description = [item.description, change && current]
    .filter(Boolean)
    .join(' ');

  if (item.type === 'boolean') {
    return (
      <Flex direction="column" gap="1">
        <Switch label={label} isSelected={value === true} onChange={onChange} />
        {description && (
          <Text variant="body-small" color="secondary">
            {description}
          </Text>
        )}
      </Flex>
    );
  }
  if (item.enum) {
    const allowed = item.enum;
    return (
      <Select
        label={label}
        description={description}
        options={allowed.map(option => ({
          value: String(option),
          label: String(option),
        }))}
        value={value === null ? null : String(value)}
        onChange={selected => {
          const option = allowed.find(o => String(o) === String(selected));
          if (option !== undefined) onChange(option);
        }}
      />
    );
  }
  return (
    <Flex direction="column" gap="1">
      <TextField
        label={label}
        description={description}
        value={value === null ? '' : String(value)}
        isInvalid={Boolean(problem)}
        onChange={text => onChange(parseInput(item, text))}
      />
      {problem && (
        <Text variant="body-small" color="danger">
          {label} {problem}
        </Text>
      )}
    </Flex>
  );
};

const ValuesForm = (props: {
  values: HelmValuesResponse;
  changes: Change[];
  onChange: (changes: Change[]) => void;
}) => {
  const { values, changes, onChange } = props;

  const setValue = (file: string, key: Key, newValue: HelmValue) => {
    const others = changes.filter(c => !isSameKey(c, file, key.path));
    const isUnchanged =
      newValue === key.value || (key.value === null && newValue === '');
    onChange(
      isUnchanged
        ? others
        : [...others, { file, path: key.path, oldValue: key.value, newValue }],
    );
  };

  return (
    <Flex direction="column" gap="4">
      {values.files.map(file => (
        <Card key={file.path}>
          <CardHeader>
            <Text as="h3" variant="title-x-small">
              {file.title}
            </Text>
            <Text variant="body-small" color="secondary">
              {file.path}
            </Text>
          </CardHeader>
          <CardBody>
            <Flex direction="column" gap="4">
              {file.keys.map(key => (
                <ValueInput
                  key={key.path.join('\0')}
                  item={key}
                  change={changes.find(c => isSameKey(c, file.path, key.path))}
                  onChange={value => setValue(file.path, key, value)}
                />
              ))}
            </Flex>
          </CardBody>
        </Card>
      ))}
    </Flex>
  );
};

export const HelmValuesEditor = (props: EditorProps) => {
  const { formContext, formData, onChange, rawErrors, uiSchema } = props;
  const api = useApi(helmValuesApiRef);
  const systemField = uiSchema?.['ui:options']?.systemField ?? 'system';
  const system: string | undefined = formContext?.formData?.[systemField];

  const {
    value: values,
    loading,
    error,
  } = useAsync(
    async () => (system ? api.getValues(system) : undefined),
    [api, system],
  );

  // Changes made for another System must never be sent for this one.
  const isStale = Boolean(system) && formData?.system !== system;
  useEffect(() => {
    if (system && isStale) onChange({ system, changes: [] });
  }, [system, isStale, onChange]);

  if (!system) {
    return <Alert status="info" title="Select a system first" />;
  }
  if (error) {
    return (
      <Alert
        status="danger"
        title="Could not load the Helm values"
        description={error.message}
      />
    );
  }
  if (loading || values?.system !== system) {
    return <Alert status="info" isPending title="Loading Helm values" />;
  }
  return (
    <Flex direction="column" gap="4">
      {rawErrors?.map(message => (
        <Alert key={message} status="danger" title={message} />
      ))}
      <ValuesForm
        values={values}
        changes={isStale ? [] : formData?.changes ?? []}
        onChange={changes => onChange({ system, changes })}
      />
    </Flex>
  );
};

export const validateEditor: NonNullable<
  Parameters<typeof createFormField>[0]['validation']
> = async (data, field, { apiHolder }) => {
  const value = data as EditorValue | undefined;
  // Templates can also change other things, so no changes are fine.
  if (!value?.changes?.length) return;
  const api = apiHolder.get(helmValuesApiRef);
  if (!api) return;
  try {
    const { files } = await api.getValues(value.system);
    for (const change of value.changes) {
      const key = files
        .find(f => f.path === change.file)
        ?.keys.find(k => isSameKey(change, change.file, k.path));
      const name = key?.title ?? change.path.join('.');
      if (!key) {
        field.addError(`${name} can no longer be edited`);
      } else if (key.value !== change.oldValue) {
        field.addError(`${name} was changed by someone else. Reload the page`);
      } else {
        const problem = validateValue(key, change.newValue);
        if (problem) field.addError(`${name} ${problem}`);
      }
    }
  } catch (error) {
    field.addError(`Could not check the values: ${(error as Error).message}`);
  }
};

export const helmValuesEditorField = createFormField({
  name: 'HelmValuesEditor',
  component: HelmValuesEditor as (
    props: FieldExtensionComponentProps<any, any>,
  ) => JSX.Element,
  validation: validateEditor,
  schema: fieldSchema,
});

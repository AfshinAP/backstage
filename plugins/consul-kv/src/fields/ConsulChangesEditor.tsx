import { Progress, useApi } from '@backstage/frontend-plugin-api';
import {
  type FieldExtensionComponentProps,
  makeFieldSchema,
} from '@backstage/plugin-scaffolder-react';
import { createFormField } from '@backstage/plugin-scaffolder-react/alpha';
import {
  Alert,
  Badge,
  Button,
  Card,
  CardBody,
  CardHeader,
  Flex,
  Select,
  Text,
} from '@backstage/ui';
import type {
  KvChange,
  KvComponent,
  KvInfo,
} from '@internal/backstage-plugin-consul-kv-common';
import { type KeyboardEvent, useEffect, useState } from 'react';
import useAsync from 'react-use/esm/useAsync';
import { consulKvApiRef } from '../api';
import { KeyForm, type SaveKey } from '../components/KeyForm';
import { KeyList } from '../components/KeyList';

const fieldSchema = makeFieldSchema({
  output: z =>
    z.object({
      system: z.string(),
      changes: z.array(
        z.object({
          component: z.string(),
          key: z.string(),
          action: z.enum(['create', 'update']),
          modifyIndex: z.number().optional(),
          value: z.string(),
        }),
      ),
      isEditing: z
        .boolean()
        .optional()
        .describe('Set while a key is open, so that its text is not lost'),
    }),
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

/** What is open: a key, or a new key in the folder. */
type OpenKey = { key: string } | { draft?: KvChange };

const isSame = (a: KvChange, b: { component: string; key: string }) =>
  a.component === b.component && a.key === b.key;

/** Without this, Enter in a text field would go to the next page. */
const ignoreEnter = (event: KeyboardEvent) => {
  if (event.key === 'Enter' && event.target instanceof HTMLInputElement) {
    event.preventDefault();
  }
};

const DraftList = (props: {
  changes: KvChange[];
  components: KvComponent[];
  isDisabled: boolean;
  onEdit: (change: KvChange) => void;
  onRemove: (change: KvChange) => void;
}) => (
  <Card>
    <CardHeader>
      <Text as="h3" variant="title-x-small">
        Draft changes
      </Text>
      <Text variant="body-small" color="secondary">
        Consul is changed when the template runs.
      </Text>
    </CardHeader>
    <CardBody>
      <Flex direction="column" gap="2">
        {!props.changes.length && <Text>No changes yet</Text>}
        {props.changes.map(change => {
          const component = props.components.find(
            item => item.entityRef === change.component,
          );
          const name = `${component?.info?.prefix ?? ''}${change.key}`;
          return (
            <Flex
              key={`${change.component}\0${change.key}`}
              align="center"
              gap="2"
            >
              <Badge>{change.action === 'create' ? 'New' : 'Changed'}</Badge>
              <Text style={{ flex: 1 }}>{name}</Text>
              <Button
                variant="tertiary"
                aria-label={`Edit draft of ${name}`}
                isDisabled={props.isDisabled || !component?.info}
                onPress={() => props.onEdit(change)}
              >
                Edit
              </Button>
              <Button
                variant="tertiary"
                aria-label={`Remove draft of ${name}`}
                isDisabled={props.isDisabled}
                onPress={() => props.onRemove(change)}
              >
                Remove
              </Button>
            </Flex>
          );
        })}
      </Flex>
    </CardBody>
  </Card>
);

const Editor = (props: {
  components: KvComponent[];
  changes: KvChange[];
  onChange: (changes: KvChange[], isEditing: boolean) => void;
}) => {
  const { components, changes, onChange } = props;
  const usable = components.filter(component => component.info);
  const [selected, setSelected] = useState(usable[0]?.entityRef);
  const [folder, setFolder] = useState('');
  const [open, setOpenState] = useState<OpenKey>();

  const setOpen = (next: OpenKey | undefined, newChanges = changes) => {
    setOpenState(next);
    onChange(newChanges, Boolean(next));
  };
  const select = (component: string) => {
    if (component === selected) return;
    setSelected(component);
    setFolder('');
  };

  if (!components.length) {
    return (
      <Alert
        status="info"
        icon
        title="No component of this system uses Consul"
        description="Go on to the next page."
      />
    );
  }

  const component = usable.find(({ entityRef }) => entityRef === selected);
  // Deleting is only possible on the page of the Component.
  const info: KvInfo | undefined = component?.info && {
    ...component.info,
    can: { ...component.info.can, delete: false },
  };

  let content;
  if (info && open) {
    const edited =
      'key' in open
        ? changes.find(change =>
            isSame(change, { component: info.entityRef, key: open.key }),
          )
        : open.draft;
    const save: SaveKey = async (key, value, modifyIndex) => {
      const change: KvChange = {
        component: info.entityRef,
        key,
        action: modifyIndex === undefined ? 'create' : 'update',
        ...(modifyIndex !== undefined && { modifyIndex }),
        value,
      };
      const others = changes.filter(item => item !== edited);
      if (others.some(item => isSame(item, change))) {
        throw new Error(`There is already a draft of '${key}'`);
      }
      setOpen(undefined, [...others, change]);
    };
    const formProps = {
      info,
      draft: edited,
      onSave: save,
      saveLabel: 'Add to draft',
      allowFolders: false,
    };
    content =
      'key' in open ? (
        <KeyForm
          {...formProps}
          key={open.key}
          keyName={open.key}
          onClose={() => setOpenState(undefined)}
          onCancel={() => setOpen(undefined)}
        />
      ) : (
        <KeyForm
          {...formProps}
          folder={edited ? '' : folder}
          onClose={() => setOpenState(undefined)}
          onCancel={() => setOpen(undefined)}
        />
      );
  } else if (info) {
    content = (
      <KeyList
        key={`${info.entityRef}\0${folder}`}
        info={info}
        folder={folder}
        onOpenFolder={setFolder}
        onOpenKey={key => setOpen({ key })}
        onCreate={() => setOpen({})}
      />
    );
  }

  return (
    <>
      <DraftList
        changes={changes}
        components={components}
        isDisabled={Boolean(open)}
        onEdit={change => {
          select(change.component);
          setOpen(
            change.action === 'update'
              ? { key: change.key }
              : { draft: change },
          );
        }}
        onRemove={change =>
          onChange(
            changes.filter(item => item !== change),
            false,
          )
        }
      />
      {components
        .filter(({ problem }) => problem)
        .map(({ entityRef, title, problem }) => (
          <Alert
            key={entityRef}
            status="warning"
            icon
            title={`${title} cannot be changed`}
            description={problem}
          />
        ))}
      {usable.length > 0 && (
        <Select
          label="Component"
          options={usable.map(({ entityRef, title }) => ({
            value: entityRef,
            label: title,
          }))}
          isDisabled={Boolean(open)}
          value={selected ?? null}
          onChange={key => key && select(String(key))}
        />
      )}
      {content}
    </>
  );
};

/** Drafts Consul changes for the Components of the selected System. */
export const ConsulChangesEditor = (props: EditorProps) => {
  const { formContext, formData, onChange, rawErrors, uiSchema } = props;
  const api = useApi(consulKvApiRef);
  const systemField = uiSchema?.['ui:options']?.systemField ?? 'system';
  const system: string | undefined = formContext?.formData?.[systemField];

  const { value: loaded, error } = useAsync(
    async () =>
      system
        ? { system, components: await api.listComponents(system) }
        : undefined,
    [api, system],
  );

  // Changes made for another System must never be sent for this one.
  const isStale = Boolean(system) && formData?.system !== system;
  useEffect(() => {
    if (system && isStale) onChange({ system, changes: [] });
  }, [system, isStale, onChange]);

  // Nothing is open when the page is shown again.
  const [isFirst, setIsFirst] = useState(true);
  useEffect(() => {
    if (!isFirst) return;
    setIsFirst(false);
    if (!isStale && formData?.isEditing) {
      onChange({ system: formData.system, changes: formData.changes });
    }
  }, [isFirst, isStale, formData, onChange]);

  if (!system) return <Alert status="info" title="Select a system first" />;
  if (error) {
    return (
      <Alert
        status="danger"
        icon
        title="Could not load the components"
        description={error.message}
      />
    );
  }
  if (loaded?.system !== system || isStale) return <Progress />;
  return (
    <Flex direction="column" gap="4" onKeyDownCapture={ignoreEnter}>
      {rawErrors?.map(message => (
        <Alert key={message} status="danger" icon title={message} />
      ))}
      <Editor
        key={system}
        components={loaded.components}
        changes={formData?.changes ?? []}
        onChange={(changes, isEditing) =>
          onChange({ system, changes, ...(isEditing && { isEditing }) })
        }
      />
    </Flex>
  );
};

export const validateConsulChanges: NonNullable<
  Parameters<typeof createFormField>[0]['validation']
> = async (data, field, { apiHolder }) => {
  const value = data as EditorValue | undefined;
  if (value?.isEditing) {
    field.addError('Add the open key to the draft or cancel it first');
    return;
  }
  const api = apiHolder.get(consulKvApiRef);
  if (!api) return;
  await Promise.all(
    (value?.changes ?? []).map(async ({ component, key, ...change }) => {
      try {
        const { modifyIndex } = await api.getValue(component, key);
        if (change.action === 'create') {
          field.addError(`${key} already exists. Remove it from the draft`);
        } else if (modifyIndex !== change.modifyIndex) {
          field.addError(
            `${key} was changed by someone else. Edit your draft again`,
          );
        }
      } catch (error) {
        const { name, message } = error as Error;
        if (name !== 'NotFoundError') {
          field.addError(`Could not check ${key}: ${message}`);
        } else if (change.action === 'update') {
          field.addError(`${key} was deleted. Remove it from the draft`);
        }
      }
    }),
  );
};

export const consulChangesEditorField = createFormField({
  name: 'ConsulChangesEditor',
  component: ConsulChangesEditor as (
    props: FieldExtensionComponentProps<any, any>,
  ) => JSX.Element,
  validation: validateConsulChanges,
  schema: fieldSchema,
});

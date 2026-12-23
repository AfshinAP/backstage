import { Progress, useApi } from '@backstage/frontend-plugin-api';
import {
  type FieldExtensionComponentProps,
  makeFieldSchema,
  useTemplateSecrets,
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
import {
  type SecretChange,
  type SecretChangeValues,
  type SecretData,
  VAULT_CHANGES_SECRET,
  type VaultComponent,
  type VaultInfo,
} from '@internal/backstage-plugin-vault-kv-common';
import { type KeyboardEvent, useEffect, useRef, useState } from 'react';
import useAsync from 'react-use/esm/useAsync';
import { vaultKvApiRef } from '../api';
import {
  CreateSecret,
  EditSecret,
  type SaveSecret,
} from '../components/SecretForm';
import { SecretList } from '../components/SecretList';

const fieldSchema = makeFieldSchema({
  output: z =>
    z.object({
      system: z.string(),
      changes: z
        .array(
          z.object({
            component: z.string(),
            path: z.string(),
            action: z.enum(['create', 'update']),
            currentVersion: z.number().optional(),
            fields: z.array(z.string()),
          }),
        )
        .describe(
          `The changed secrets without values. Those are in the scaffolder secret '${VAULT_CHANGES_SECRET}'`,
        ),
      isEditing: z
        .boolean()
        .optional()
        .describe('Set while a secret is open, so that its input is not lost'),
    }),
  uiOptions: z =>
    z.object({
      systemField: z
        .string()
        .optional()
        .describe('Name of the parameter that holds the System entity ref'),
      requireChangeIn: z
        .array(z.string())
        .optional()
        .describe(
          'Names of parameters with `changes`, of which one must not be empty',
        ),
    }),
});

type EditorValue = typeof fieldSchema.TOutput;
type EditorProps = typeof fieldSchema.TProps;

/** A change with its values, which must never get into the form data. */
type Draft = { change: SecretChange; data: SecretData };

/** What is open: a secret, or a new secret in the folder. */
type OpenSecret = { path: string } | { draft?: Draft };

type Target = { component: string; path: string };
const isSame = (a: Target, b: Target) =>
  a.component === b.component && a.path === b.path;

/** Without this, Enter in a text field would go to the next page. */
const ignoreEnter = (event: KeyboardEvent) => {
  if (event.key === 'Enter' && event.target instanceof HTMLInputElement) {
    event.preventDefault();
  }
};

function parseValues(text: string | undefined): SecretChangeValues[] {
  return text ? JSON.parse(text) : [];
}

/** Names of the fields that were added, changed or removed. */
function changedFields(before: SecretData, after: SecretData): string[] {
  const names = new Set([...Object.keys(before), ...Object.keys(after)]);
  return [...names].filter(
    name =>
      Object.hasOwn(before, name) !== Object.hasOwn(after, name) ||
      JSON.stringify(before[name]) !== JSON.stringify(after[name]),
  );
}

const DraftList = (props: {
  drafts: Draft[];
  components: VaultComponent[];
  isDisabled: boolean;
  onEdit: (draft: Draft) => void;
  onRemove: (draft: Draft) => void;
}) => (
  <Card>
    <CardHeader>
      <Text as="h3" variant="title-x-small">
        Draft changes
      </Text>
      <Text variant="body-small" color="secondary">
        Vault is changed when the template runs.
      </Text>
    </CardHeader>
    <CardBody>
      <Flex direction="column" gap="2">
        {!props.drafts.length && <Text>No changes yet</Text>}
        {props.drafts.map(draft => {
          const { change } = draft;
          const component = props.components.find(
            item => item.entityRef === change.component,
          );
          const name = `${component?.info?.path ?? ''}${change.path}`;
          return (
            <Flex
              key={`${change.component}\0${change.path}`}
              align="center"
              gap="2"
            >
              <Badge>{change.action === 'create' ? 'New' : 'Changed'}</Badge>
              <Flex direction="column" gap="0" style={{ flex: 1 }}>
                <Text>{name}</Text>
                <Text variant="body-small" color="secondary">
                  {change.fields.join(', ')}
                </Text>
              </Flex>
              <Button
                variant="tertiary"
                aria-label={`Edit draft of ${name}`}
                isDisabled={props.isDisabled || !component?.info}
                onPress={() => props.onEdit(draft)}
              >
                Edit
              </Button>
              <Button
                variant="tertiary"
                aria-label={`Remove draft of ${name}`}
                isDisabled={props.isDisabled}
                onPress={() => props.onRemove(draft)}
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
  components: VaultComponent[];
  drafts: Draft[];
  onChange: (drafts: Draft[], isEditing: boolean) => void;
}) => {
  const { components, drafts, onChange } = props;
  const usable = components.filter(component => component.info);
  const [selected, setSelected] = useState(usable[0]?.entityRef);
  const [folder, setFolder] = useState('');
  const [open, setOpenState] = useState<OpenSecret>();

  const setOpen = (next: OpenSecret | undefined, newDrafts = drafts) => {
    setOpenState(next);
    onChange(newDrafts, Boolean(next));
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
        title="No component of this system uses Vault"
        description="Go on to the next page."
      />
    );
  }

  const component = usable.find(({ entityRef }) => entityRef === selected);
  // Deleting is only possible on the page of the Component.
  const info: VaultInfo | undefined = component?.info && {
    ...component.info,
    can: { ...component.info.can, delete: false, destroy: false },
  };
  const canEdit = Boolean(info?.can.update && info.can.reveal);

  let content;
  if (info && open) {
    const edited =
      'path' in open
        ? drafts.find(({ change }) =>
            isSame(change, { component: info.entityRef, path: open.path }),
          )
        : open.draft;
    const save: SaveSecret = async (path, data, current) => {
      const change: SecretChange = {
        component: info.entityRef,
        path,
        action: current ? 'update' : 'create',
        ...(current && { currentVersion: current.currentVersion }),
        fields: changedFields(current?.data ?? {}, data),
      };
      const others = drafts.filter(item => item !== edited);
      if (others.some(item => isSame(item.change, change))) {
        throw new Error(`There is already a draft of '${path}'`);
      }
      setOpen(undefined, [...others, { change, data }]);
    };
    const formProps = {
      info,
      draft: edited && {
        path: edited.change.path,
        data: edited.data,
        currentVersion: edited.change.currentVersion,
      },
      onSave: save,
      saveLabel: 'Add to draft',
      // Saving has closed the form already.
      onSaved: () => {},
      onCancel: () => setOpen(undefined),
    };
    content =
      'path' in open ? (
        <EditSecret {...formProps} key={open.path} path={open.path} />
      ) : (
        <CreateSecret {...formProps} folder={edited ? '' : folder} />
      );
  } else if (info) {
    content = (
      <>
        {!canEdit && (
          <Alert
            status="info"
            icon
            title="You are not allowed to edit the secrets of this component"
          />
        )}
        <SecretList
          key={`${info.entityRef}\0${folder}`}
          info={info}
          folder={folder}
          onOpenFolder={setFolder}
          onOpenSecret={path => canEdit && setOpen({ path })}
          onCreate={() => setOpen({})}
        />
      </>
    );
  }

  return (
    <>
      <DraftList
        drafts={drafts}
        components={components}
        isDisabled={Boolean(open)}
        onEdit={draft => {
          select(draft.change.component);
          setOpen(
            draft.change.action === 'update'
              ? { path: draft.change.path }
              : { draft },
          );
        }}
        onRemove={draft =>
          onChange(
            drafts.filter(item => item !== draft),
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

/**
 * Drafts Vault changes for the Components of the selected System. The values
 * are kept as a scaffolder secret, and only the names in the form data.
 */
export const VaultChangesEditor = (props: EditorProps) => {
  const { formContext, formData, onChange, rawErrors, uiSchema } = props;
  const api = useApi(vaultKvApiRef);
  const { secrets, setSecrets } = useTemplateSecrets();
  const systemField = uiSchema?.['ui:options']?.systemField ?? 'system';
  const system: string | undefined = formContext?.formData?.[systemField];

  const { value: loaded, error } = useAsync(
    async () =>
      system
        ? { system, components: await api.listComponents(system) }
        : undefined,
    [api, system],
  );

  const values = parseValues(secrets[VAULT_CHANGES_SECRET]);
  const changes = formData?.changes ?? [];
  const drafts = changes.flatMap((change): Draft[] => {
    const found = values.find(item => isSame(item, change));
    return found ? [{ change, data: found.data }] : [];
  });

  const save = (newDrafts: Draft[], isEditing: boolean) => {
    if (!system) return;
    const newValues = newDrafts.map(
      ({ change, data }): SecretChangeValues => ({
        component: change.component,
        path: change.path,
        data,
      }),
    );
    setSecrets({
      [VAULT_CHANGES_SECRET]: newValues.length ? JSON.stringify(newValues) : '',
    });
    onChange({
      system,
      changes: newDrafts.map(({ change }) => change),
      ...(isEditing && { isEditing }),
    });
  };

  // Changes made for another System must never be sent for this one.
  const isStale = Boolean(system) && formData?.system !== system;
  // Starting a task again brings back the form data, but never the values.
  const isIncomplete = !isStale && drafts.length < changes.length;
  // Nothing is open when the page is shown again.
  const [hasLostValues] = useState(isIncomplete);
  const isFirst = useRef(true);
  useEffect(() => {
    const wasFirst = isFirst.current;
    isFirst.current = false;
    if (isStale) {
      save([], false);
    } else if (wasFirst && (isIncomplete || formData?.isEditing)) {
      save(drafts, false);
    }
  });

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
      {hasLostValues && (
        <Alert
          status="warning"
          icon
          title="Some drafts were removed"
          description="Values of secrets are not kept when a template is started again. Enter them once more."
        />
      )}
      <Editor
        key={system}
        components={loaded.components}
        drafts={drafts}
        onChange={save}
      />
    </Flex>
  );
};

export const validateVaultChanges: NonNullable<
  Parameters<typeof createFormField>[0]['validation']
> = async (data, field, { apiHolder, formData, uiSchema }) => {
  const value = data as EditorValue | undefined;
  if (value?.isEditing) {
    field.addError('Add the open secret to the draft or cancel it first');
    return;
  }
  const required = (uiSchema?.['ui:options'] as any)?.requireChangeIn as
    | string[]
    | undefined;
  const all = formData as Record<string, any> | undefined;
  if (required && !required.some(name => all?.[name]?.changes?.length)) {
    field.addError('Change at least one value on this or an earlier page');
    return;
  }
  const api = apiHolder.get(vaultKvApiRef);
  if (!api) return;
  await Promise.all(
    (value?.changes ?? []).map(async ({ component, path, ...change }) => {
      try {
        const { currentVersion } = await api.getSecret(component, path);
        if (change.action === 'create') {
          field.addError(`${path} already exists. Remove it from the draft`);
        } else if (currentVersion !== change.currentVersion) {
          field.addError(
            `${path} was changed by someone else. Edit your draft again`,
          );
        }
      } catch (error) {
        const { name, message } = error as Error;
        if (name !== 'NotFoundError') {
          field.addError(`Could not check ${path}: ${message}`);
        } else if (change.action === 'update') {
          field.addError(`${path} was deleted. Remove it from the draft`);
        }
      }
    }),
  );
};

export const vaultChangesEditorField = createFormField({
  name: 'VaultChangesEditor',
  component: VaultChangesEditor as (
    props: FieldExtensionComponentProps<any, any>,
  ) => JSX.Element,
  validation: validateVaultChanges,
  schema: fieldSchema,
});

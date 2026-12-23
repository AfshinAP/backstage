import { useApi } from '@backstage/frontend-plugin-api';
import {
  type FieldExtensionComponentProps,
  makeFieldSchema,
  useTemplateSecrets,
} from '@backstage/plugin-scaffolder-react';
import { createFormField } from '@backstage/plugin-scaffolder-react/alpha';
import { createMaskedDiff } from '@internal/backstage-plugin-scaffolder-approvals-common';
import { ChangePreview } from '@internal/backstage-plugin-scaffolder-approvals-react';
import {
  type SecretChange,
  type SecretChangeValues,
  VAULT_CHANGES_SECRET,
} from '@internal/backstage-plugin-vault-kv-common';
import { vaultKvApiRef } from '../api';

const fieldSchema = makeFieldSchema({
  output: z => z.any().describe('Nothing. This field only shows something'),
  uiOptions: z =>
    z.object({
      changesField: z
        .string()
        .optional()
        .describe('Name of the parameter with the VaultChangesEditor'),
    }),
});

/** Shows the fields of the drafted Vault changes as a diff, without values. */
export const VaultChangesDiff = (props: typeof fieldSchema.TProps) => {
  const { formContext, uiSchema } = props;
  const api = useApi(vaultKvApiRef);
  const { secrets } = useTemplateSecrets();
  const name = uiSchema?.['ui:options']?.changesField ?? 'vault';
  const value = formContext?.formData?.[name];
  const changes: SecretChange[] = value?.changes ?? [];
  if (!changes.length) return null;

  const load = async () => {
    const values: SecretChangeValues[] = JSON.parse(
      secrets[VAULT_CHANGES_SECRET] || '[]',
    );
    const components = await api.listComponents(value.system);
    return Promise.all(
      changes.map(async ({ component, path, action, currentVersion }) => {
        const info = components.find(
          item => item.entityRef === component,
        )?.info;
        const after = values.find(
          item => item.component === component && item.path === path,
        );
        if (!after) throw new Error(`The values of ${path} are missing`);
        let before: Record<string, unknown> | undefined;
        if (action === 'update') {
          const { versions } = await api.getSecret(component, path);
          // A deleted version has no values that could be compared.
          const isAvailable = versions.some(
            ({ version, state }) =>
              version === currentVersion && state === 'available',
          );
          before = isAvailable
            ? (await api.reveal(component, path, currentVersion!)).data
            : {};
        }
        return createMaskedDiff({
          source: 'Vault',
          name: `${info?.path ?? ''}${path}`,
          before,
          after: after.data,
        });
      }),
    );
  };
  return (
    <ChangePreview
      title="Vault changes"
      cacheKey={JSON.stringify(value)}
      load={load}
    />
  );
};

export const vaultChangesDiffField = createFormField({
  name: 'VaultChangesDiff',
  component: VaultChangesDiff as (
    props: FieldExtensionComponentProps<any, any>,
  ) => JSX.Element,
  schema: fieldSchema,
});

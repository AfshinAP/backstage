import { useApi } from '@backstage/frontend-plugin-api';
import {
  type FieldExtensionComponentProps,
  makeFieldSchema,
} from '@backstage/plugin-scaffolder-react';
import { createFormField } from '@backstage/plugin-scaffolder-react/alpha';
import type { KvChange } from '@internal/backstage-plugin-consul-kv-common';
import { createTextDiff } from '@internal/backstage-plugin-scaffolder-approvals-common';
import { ChangePreview } from '@internal/backstage-plugin-scaffolder-approvals-react';
import { consulKvApiRef } from '../api';

const fieldSchema = makeFieldSchema({
  output: z => z.any().describe('Nothing. This field only shows something'),
  uiOptions: z =>
    z.object({
      changesField: z
        .string()
        .optional()
        .describe('Name of the parameter with the ConsulChangesEditor'),
    }),
});

/** Shows the drafted Consul changes as a diff. */
export const ConsulChangesDiff = (props: typeof fieldSchema.TProps) => {
  const { formContext, uiSchema } = props;
  const api = useApi(consulKvApiRef);
  const name = uiSchema?.['ui:options']?.changesField ?? 'consul';
  const value = formContext?.formData?.[name];
  const changes: KvChange[] = value?.changes ?? [];
  if (!changes.length) return null;

  return (
    <ChangePreview
      title="Consul changes"
      cacheKey={JSON.stringify(value)}
      load={async () => {
        const components = await api.listComponents(value.system);
        return Promise.all(
          changes.map(async change => {
            const { component, key, action } = change;
            const info = components.find(
              item => item.entityRef === component,
            )?.info;
            return createTextDiff({
              source: 'Consul',
              name: `${info?.prefix ?? ''}${key}`,
              before:
                action === 'create'
                  ? undefined
                  : (await api.getValue(component, key)).value ?? '',
              after: change.value,
            });
          }),
        );
      }}
    />
  );
};

export const consulChangesDiffField = createFormField({
  name: 'ConsulChangesDiff',
  component: ConsulChangesDiff as (
    props: FieldExtensionComponentProps<any, any>,
  ) => JSX.Element,
  schema: fieldSchema,
});

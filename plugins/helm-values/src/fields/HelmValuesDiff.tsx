import { useApi } from '@backstage/frontend-plugin-api';
import {
  type FieldExtensionComponentProps,
  makeFieldSchema,
} from '@backstage/plugin-scaffolder-react';
import { createFormField } from '@backstage/plugin-scaffolder-react/alpha';
import { ChangePreview } from '@internal/backstage-plugin-scaffolder-approvals-react';
import { helmValuesApiRef } from '../api';

const fieldSchema = makeFieldSchema({
  output: z => z.any().describe('Nothing. This field only shows something'),
  uiOptions: z =>
    z.object({
      changesField: z
        .string()
        .optional()
        .describe('Name of the parameter with the HelmValuesEditor'),
    }),
});

/** Shows the changed Helm values as a diff of their files. */
export const HelmValuesDiff = (props: typeof fieldSchema.TProps) => {
  const { formContext, uiSchema } = props;
  const api = useApi(helmValuesApiRef);
  const name = uiSchema?.['ui:options']?.changesField ?? 'values';
  const value = formContext?.formData?.[name];
  if (!value?.changes?.length) return null;
  return (
    <ChangePreview
      title="Helm values"
      cacheKey={JSON.stringify(value)}
      load={() => api.getDiffs(value.system, value.changes)}
    />
  );
};

export const helmValuesDiffField = createFormField({
  name: 'HelmValuesDiff',
  component: HelmValuesDiff as (
    props: FieldExtensionComponentProps<any, any>,
  ) => JSX.Element,
  schema: fieldSchema,
});

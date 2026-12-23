import { useApi } from '@backstage/frontend-plugin-api';
import { makeFieldSchema } from '@backstage/plugin-scaffolder-react';
import { createFormField } from '@backstage/plugin-scaffolder-react/alpha';
import { Alert, Select } from '@backstage/ui';
import useAsync from 'react-use/esm/useAsync';
import { helmValuesApiRef } from '../api';

const fieldSchema = makeFieldSchema({ output: z => z.string() });

export const AccessibleSystemPicker = (props: typeof fieldSchema.TProps) => {
  const { formData, onChange, rawErrors, required, schema } = props;
  const api = useApi(helmValuesApiRef);
  const {
    value: systems,
    loading,
    error,
  } = useAsync(() => api.listSystems(), [api]);

  if (error) {
    return (
      <Alert
        status="danger"
        title="Could not load your systems"
        description={error.message}
      />
    );
  }
  if (systems?.length === 0) {
    return (
      <Alert
        status="info"
        title="No systems available"
        description="You do not have permission to change the Helm values of any system."
      />
    );
  }
  return (
    <Select
      label={schema.title ?? 'System'}
      description={schema.description}
      isRequired={required}
      isDisabled={loading}
      isInvalid={Boolean(rawErrors?.length) && !formData}
      placeholder={loading ? 'Loading systems' : 'Select a system'}
      options={(systems ?? []).map(system => ({
        value: system.entityRef,
        label: system.title,
      }))}
      value={formData ?? null}
      onChange={key => onChange(key ? String(key) : undefined)}
    />
  );
};

export const accessibleSystemPickerField = createFormField({
  name: 'AccessibleSystemPicker',
  component: AccessibleSystemPicker,
  schema: fieldSchema,
});

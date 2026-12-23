import { InputError } from '@backstage/errors';
import {
  isSecretData,
  type SecretChange,
  type SecretChangeValues,
  type SecretData,
  VAULT_CHANGES_SECRET,
} from '@internal/backstage-plugin-vault-kv-common';

/**
 * Reads the values of the changes from the secrets of the task.
 *
 * They are not an input of the actions, because the scaffolder hides every word
 * of such an input in the log, including the names of the secrets. Errors must
 * not quote the text for the same reason that they are never logged.
 */
export function getValues(
  secrets: Record<string, string> | undefined,
): (change: SecretChange) => SecretData {
  let values: SecretChangeValues[];
  try {
    values = JSON.parse(secrets?.[VAULT_CHANGES_SECRET] || '[]');
  } catch {
    throw new InputError(`The secret '${VAULT_CHANGES_SECRET}' is not valid`);
  }
  if (!Array.isArray(values)) {
    throw new InputError(`The secret '${VAULT_CHANGES_SECRET}' is not valid`);
  }
  return ({ component, path }) => {
    const data = values.find(
      item => item?.component === component && item.path === path,
    )?.data;
    if (!isSecretData(data)) {
      throw new InputError(
        `The values of '${path}' of ${component} are missing. Start the template again and enter them`,
      );
    }
    return data;
  };
}

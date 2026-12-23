import type { SecretData } from './types';

/** Vault's default limit for one version of a secret in its own storage. */
export const MAX_SECRET_BYTES = 1024 * 1024;

export function isSecretData(value: unknown): value is SecretData {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Finds numbers that JavaScript has rounded, or may have. Saving them would
 * silently change the secret.
 */
export function hasInexactNumber(value: unknown): boolean {
  if (typeof value === 'number') {
    return (
      !Number.isFinite(value) ||
      (Number.isInteger(value) && !Number.isSafeInteger(value))
    );
  }
  if (typeof value === 'object' && value !== null) {
    return Object.values(value).some(hasInexactNumber);
  }
  return false;
}

/** Explains why the data cannot be saved, or returns undefined. */
export function validateData(data: SecretData): string | undefined {
  if (Object.keys(data).some(name => name === '')) {
    return 'Every value needs a key';
  }
  if (hasInexactNumber(data)) {
    return 'The secret has a number that is too large to be handled exactly. Put it in quotes, or use Vault itself';
  }
  if (
    new TextEncoder().encode(JSON.stringify(data)).length > MAX_SECRET_BYTES
  ) {
    return `Secrets can have at most ${MAX_SECRET_BYTES / 1024} KB`;
  }
  return undefined;
}

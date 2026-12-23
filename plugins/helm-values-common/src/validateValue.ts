import type { HelmValuesKey } from './config';

const MAX_LENGTH = 1024;

/** Returns what is wrong with a new value, or undefined if it is allowed. */
export function validateValue(
  key: HelmValuesKey,
  value: unknown,
): string | undefined {
  switch (key.type) {
    case 'boolean':
      if (typeof value !== 'boolean') return 'must be true or false';
      break;
    case 'integer':
      if (!Number.isSafeInteger(value)) return 'must be a whole number';
      break;
    case 'number':
      if (!Number.isFinite(value)) return 'must be a number';
      break;
    default:
      if (typeof value !== 'string') return 'must be text';
      if (value.length > MAX_LENGTH) {
        return `must be at most ${MAX_LENGTH} characters`;
      }
      if (/\p{Cc}/u.test(value)) {
        return 'must not contain line breaks or control characters';
      }
      if (key.pattern && !new RegExp(key.pattern).test(value)) {
        return `must match ${key.pattern}`;
      }
  }
  if (typeof value === 'number') {
    if (key.minimum !== undefined && value < key.minimum) {
      return `must be at least ${key.minimum}`;
    }
    if (key.maximum !== undefined && value > key.maximum) {
      return `must be at most ${key.maximum}`;
    }
  }
  if (key.enum && !key.enum.some(allowed => allowed === value)) {
    return `must be one of: ${key.enum.join(', ')}`;
  }
  return undefined;
}

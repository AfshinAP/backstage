/** Annotation on a Component with the path of its folder in Consul KV. */
export const CONSUL_KV_PREFIX_ANNOTATION = 'consul.io/kv-prefix';

/** Consul's default limit for one value. */
export const MAX_VALUE_BYTES = 512 * 1024;

const MAX_KEY_LENGTH = 1024;

/**
 * Explains what is wrong with a key or folder, or returns undefined.
 *
 * Segments such as `..` are refused because URLs are normalized, so a request
 * for them would end up outside of the Component's folder.
 */
export function validateKey(key: string): string | undefined {
  const segments = key.replace(/\/$/, '').split('/');
  if (segments.some(segment => segment === '')) {
    return 'Names must not be empty';
  }
  if (segments.some(segment => segment === '.' || segment === '..')) {
    return "'.' and '..' are not allowed as names";
  }
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(key)) {
    return 'Control characters are not allowed';
  }
  if (key.length > MAX_KEY_LENGTH) {
    return `Keys can have at most ${MAX_KEY_LENGTH} characters`;
  }
  try {
    encodeURIComponent(key);
  } catch {
    return 'The key is not valid text';
  }
  return undefined;
}

export function isFolder(key: string): boolean {
  return key.endsWith('/');
}

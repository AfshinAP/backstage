/**
 * Annotation on a Component with the path of its folder in Vault, relative to
 * the secret engine. The same one as in the community Vault plugin.
 */
export const VAULT_PATH_ANNOTATION = 'vault.io/secrets-path';

/** Optional annotation for a secret engine other than the default one. */
export const VAULT_ENGINE_ANNOTATION = 'vault.io/secrets-engine';

const MAX_PATH_LENGTH = 1024;

/**
 * Explains what is wrong with a secret or folder path, or returns undefined.
 *
 * Segments such as `..` are refused because URLs are normalized, so a request
 * for them would end up outside of the Component's folder.
 */
export function validatePath(path: string): string | undefined {
  const segments = path.replace(/\/$/, '').split('/');
  if (segments.some(segment => segment === '')) {
    return 'Names must not be empty';
  }
  if (segments.some(segment => segment === '.' || segment === '..')) {
    return "'.' and '..' are not allowed as names";
  }
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(path)) {
    return 'Control characters are not allowed';
  }
  if (path.length > MAX_PATH_LENGTH) {
    return `Paths can have at most ${MAX_PATH_LENGTH} characters`;
  }
  try {
    encodeURIComponent(path);
  } catch {
    return 'The path is not valid text';
  }
  return undefined;
}

export function isFolder(path: string): boolean {
  return path.endsWith('/');
}

/** `a/b/c` and `a/b/c/` are both in `a/b/`. The top folder is empty. */
export function parentFolder(path: string): string {
  const end = path.replace(/\/$/, '').lastIndexOf('/');
  return path.slice(0, end + 1);
}

/** The last part of a path. Folders keep their slash. */
export function baseName(path: string): string {
  return path.slice(parentFolder(path).length);
}

/** Every folder on the way to this one, starting below the top folder. */
export function ancestors(folder: string): string[] {
  const names = folder.split('/').slice(0, -1);
  return names.map((_, index) => `${names.slice(0, index + 1).join('/')}/`);
}

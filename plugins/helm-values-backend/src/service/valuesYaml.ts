import { InputError } from '@backstage/errors';
import type { HelmValue } from '@internal/backstage-plugin-helm-values-common';
import { Document, isAlias, isScalar, parseDocument, Scalar } from 'yaml';

function parse(content: string, file: string): Document {
  const doc = parseDocument(content);
  if (doc.errors.length) {
    throw new InputError(`${file} is not valid YAML: ${doc.errors[0].message}`);
  }
  return doc as Document;
}

function readFrom(doc: Document, path: string[], file: string) {
  const node = doc.getIn(path, true);
  const resolved = isAlias(node) ? node.resolve(doc) : node;
  if (resolved === undefined || resolved === null) return null;
  const value = isScalar(resolved) ? resolved.value : resolved;
  if (value === null) return null;
  if (!['string', 'number', 'boolean'].includes(typeof value)) {
    throw new InputError(
      `'${path.join(
        '.',
      )}' in ${file} is not a single value and cannot be edited`,
    );
  }
  return value as HelmValue;
}

/** Reads single values from a YAML file. Unset keys are returned as null. */
export function readValues(
  content: string,
  paths: string[][],
  file: string,
): Array<HelmValue | null> {
  const doc = parse(content, file);
  return paths.map(path => readFrom(doc, path, file));
}

/**
 * Sets single values in a YAML file and leaves the rest of the file alone.
 *
 * Existing values are replaced in the source text, so that comments and
 * formatting are untouched. Only keys that are not set yet need a rewrite.
 */
export function writeValues(
  content: string,
  changes: Array<{ path: string[]; value: HelmValue }>,
  file: string,
): string {
  const doc = parse(content, file);
  const edits: Array<{ start: number; end: number; text: string }> = [];
  const additions: typeof changes = [];

  for (const change of changes) {
    const node = doc.getIn(change.path, true);
    if (isAlias(node) || (isScalar(node) && node.anchor)) {
      throw new InputError(
        `'${change.path.join('.')}' in ${file} uses a YAML anchor or alias. ` +
          `Changing it could change other values too, so it must be edited in Git`,
      );
    }
    const inline =
      isScalar(node) &&
      node.value !== null &&
      node.range &&
      node.type !== Scalar.BLOCK_FOLDED &&
      node.type !== Scalar.BLOCK_LITERAL;
    if (inline) {
      // Strings are always quoted: Helm would read a bare `yes` as a boolean.
      const [start, end] = node.range!;
      edits.push({ start, end, text: JSON.stringify(change.value) });
    } else {
      additions.push(change);
    }
  }

  let result = content;
  for (const { start, end, text } of edits.sort((a, b) => b.start - a.start)) {
    result = result.slice(0, start) + text + result.slice(end);
  }

  if (additions.length) {
    const updated = parse(result, file);
    for (const { path, value } of additions) {
      const scalar = new Scalar(value);
      if (typeof value === 'string') scalar.type = Scalar.QUOTE_DOUBLE;
      try {
        updated.setIn(path, scalar);
      } catch {
        throw new InputError(
          `'${path.join(
            '.',
          )}' cannot be added to ${file}, because one of its parents is not a map`,
        );
      }
    }
    result = updated.toString({ lineWidth: 0 });
  }

  const written = readValues(
    result,
    changes.map(c => c.path),
    file,
  );
  changes.forEach((change, i) => {
    if (written[i] !== change.value) {
      throw new Error(`Failed to update '${change.path.join('.')}' in ${file}`);
    }
  });
  return result;
}

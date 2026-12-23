import { structuredPatch } from 'diff';

/** The change of one file, key or secret. */
export type ChangeDiff = {
  /** Where the change is made, such as `Consul`. Used as a heading. */
  source: string;
  /** Path of the file, key or secret. */
  name: string;
  kind: 'added' | 'changed';
  /** In the format of `git diff`. Empty if nothing differs. */
  patch: string;
  /** Something that the patch cannot show. */
  note?: string;
};

export const MASK = '••••••••';

const NO_NEWLINE = '\\ No newline at end of file';
/** Above this, finding the smallest diff can take too long. */
const MAX_EDITS = 2000;

type Hunk = {
  oldStart: number;
  oldLines: number;
  newStart: number;
  newLines: number;
  lines: string[];
};

// The name is not in the patch, since it could have spaces or line breaks.
function formatPatch(hunks: Hunk[], isNew: boolean): string {
  if (!hunks.length) return '';
  return [
    'diff --git a/file b/file',
    ...(isNew ? ['new file mode 100644', '--- /dev/null'] : ['--- a/file']),
    '+++ b/file',
    ...hunks.flatMap(hunk => [
      `@@ -${hunk.oldStart},${hunk.oldLines} +${hunk.newStart},${hunk.newLines} @@`,
      ...hunk.lines,
    ]),
  ].join('\n');
}

/** Shows every line as replaced. */
function replaceAll(before: string, after: string): Hunk[] {
  const toLines = (text: string, sign: string) => {
    if (!text) return { count: 0, lines: [] };
    const lines = text.split('\n');
    const isComplete = lines[lines.length - 1] === '';
    if (isComplete) lines.pop();
    const signed = lines.map(line => sign + line);
    return {
      count: lines.length,
      lines: isComplete ? signed : [...signed, NO_NEWLINE],
    };
  };
  const removed = toLines(before, '-');
  const added = toLines(after, '+');
  return [
    {
      oldStart: removed.count ? 1 : 0,
      oldLines: removed.count,
      newStart: added.count ? 1 : 0,
      newLines: added.count,
      lines: [...removed.lines, ...added.lines],
    },
  ];
}

/** Compares two texts. `before` is undefined if there was nothing yet. */
export function createTextDiff(options: {
  source: string;
  name: string;
  before: string | undefined;
  after: string;
}): ChangeDiff {
  const { source, name, before, after } = options;
  const isNew = before === undefined;
  const hunks =
    before === after
      ? []
      : structuredPatch('a', 'b', before ?? '', after, '', '', {
          context: 3,
          maxEditLength: MAX_EDITS,
        })?.hunks ?? replaceAll(before ?? '', after);
  return {
    source,
    name,
    kind: isNew ? 'added' : 'changed',
    patch: formatPatch(hunks, isNew),
  };
}

/**
 * Compares the fields of two secrets. The result has the names of the fields
 * and never any of their values.
 */
export function createMaskedDiff(options: {
  source: string;
  name: string;
  before: Record<string, unknown> | undefined;
  after: Record<string, unknown>;
}): ChangeDiff {
  const { source, name, after } = options;
  const isNew = options.before === undefined;
  const before = options.before ?? {};
  const fields = [
    ...new Set([...Object.keys(before), ...Object.keys(after)]),
  ].sort();

  const lines = fields.flatMap(field => {
    // A line break in a name must not look like another line.
    const text = `${
      /[\r\n]/.test(field) ? JSON.stringify(field) : field
    }: ${MASK}`;
    const isBefore = Object.hasOwn(before, field);
    const isAfter = Object.hasOwn(after, field);
    if (
      isBefore &&
      isAfter &&
      JSON.stringify(before[field]) === JSON.stringify(after[field])
    ) {
      return [` ${text}`];
    }
    return [
      ...(isBefore ? [`-${text}`] : []),
      ...(isAfter ? [`+${text}${isBefore ? ' (new value)' : ''}`] : []),
    ];
  });
  const count = (sign: string) =>
    lines.filter(line => line[0] === ' ' || line[0] === sign).length;
  const isSame = lines.every(line => line[0] === ' ');
  return {
    source,
    name,
    kind: isNew ? 'added' : 'changed',
    patch: isSame
      ? ''
      : formatPatch(
          [
            {
              oldStart: count('-') ? 1 : 0,
              oldLines: count('-'),
              newStart: count('+') ? 1 : 0,
              newLines: count('+'),
              lines,
            },
          ],
          isNew,
        ),
    note: 'Values are hidden.',
  };
}

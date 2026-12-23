import {
  Badge,
  Button,
  Flex,
  Text,
  ToggleButton,
  ToggleButtonGroup,
} from '@backstage/ui';
import type { ChangeDiff } from '@internal/backstage-plugin-scaffolder-approvals-common';
import { type CSSProperties, useMemo, useState } from 'react';
import {
  Decoration,
  Diff,
  Hunk,
  isDelete,
  isInsert,
  markEdits,
  parseDiff,
  type RenderGutter,
  tokenize,
  type ViewType,
} from 'react-diff-view';
import 'react-diff-view/style/index.css';

/** Larger changes start closed, so that the page stays fast. */
const MAX_OPEN_LINES = 500;
/** Marking the changed words of more lines than this is too slow. */
const MAX_MARKED_LINES = 2000;

// Transparent colors work on both the light and the dark theme.
const COLORS = {
  '--diff-text-color': 'var(--bui-fg-primary)',
  '--diff-gutter-insert-background-color': 'rgba(46, 160, 67, 0.3)',
  '--diff-gutter-delete-background-color': 'rgba(248, 81, 73, 0.3)',
  '--diff-code-insert-background-color': 'rgba(46, 160, 67, 0.15)',
  '--diff-code-delete-background-color': 'rgba(248, 81, 73, 0.15)',
  '--diff-code-insert-edit-background-color': 'rgba(46, 160, 67, 0.4)',
  '--diff-code-delete-edit-background-color': 'rgba(248, 81, 73, 0.4)',
  '--diff-selection-background-color': 'rgba(56, 139, 253, 0.4)',
} as CSSProperties;

const BORDER = '1px solid var(--bui-border-2)';

/** Adds the signs of `git diff`, so that colors are not needed to read it. */
const renderGutter: RenderGutter = ({ change, side, renderDefault }) => {
  let sign = '';
  if (isInsert(change) && side === 'new') sign = ' +';
  if (isDelete(change) && side === 'old') sign = ' −';
  return (
    <>
      {renderDefault()}
      {sign}
    </>
  );
};

const FileDiff = (props: { change: ChangeDiff; viewType: ViewType }) => {
  const { change, viewType } = props;
  const { file, tokens, added, removed, total } = useMemo(() => {
    const [parsed] = change.patch
      ? parseDiff(change.patch, {
          // Puts old and new lines next to each other.
          nearbySequences: viewType === 'split' ? 'zip' : undefined,
        })
      : [];
    const changes = parsed?.hunks.flatMap(hunk => hunk.changes) ?? [];
    return {
      file: parsed,
      tokens:
        parsed && changes.length <= MAX_MARKED_LINES
          ? tokenize(parsed.hunks, {
              enhancers: [markEdits(parsed.hunks, { type: 'block' })],
            })
          : undefined,
      added: changes.filter(isInsert).length,
      removed: changes.filter(isDelete).length,
      total: changes.length,
    };
  }, [change.patch, viewType]);
  const [isOpen, setOpen] = useState(total <= MAX_OPEN_LINES);

  return (
    <section
      aria-label={change.name}
      style={{ ...COLORS, border: BORDER, borderRadius: 'var(--bui-radius-2)' }}
    >
      <Flex align="center" gap="2" p="2" style={{ flexWrap: 'wrap' }}>
        <Button
          size="small"
          variant="tertiary"
          aria-expanded={isOpen}
          aria-label={`${isOpen ? 'Hide' : 'Show'} ${change.name}`}
          onPress={() => setOpen(!isOpen)}
        >
          {isOpen ? '▾' : '▸'}
        </Button>
        <Text
          weight="bold"
          style={{
            flex: 1,
            fontFamily: 'monospace',
            overflowWrap: 'anywhere',
          }}
        >
          {change.name}
        </Text>
        {change.kind === 'added' && <Badge>New</Badge>}
        <Text style={{ color: 'var(--bui-fg-success)' }}>{`+${added}`}</Text>
        <Text style={{ color: 'var(--bui-fg-danger)' }}>{`−${removed}`}</Text>
      </Flex>
      {isOpen && (
        <div style={{ borderTop: BORDER, overflowX: 'auto' }}>
          {change.note && (
            <Flex p="2">
              <Text variant="body-small" color="secondary">
                {change.note}
              </Text>
            </Flex>
          )}
          {file ? (
            <Diff
              // A new file has nothing on the left side.
              viewType={change.kind === 'added' ? 'unified' : viewType}
              diffType={file.type}
              hunks={file.hunks}
              tokens={tokens}
              renderGutter={renderGutter}
            >
              {hunks =>
                hunks.flatMap(hunk => [
                  <Decoration key={`@${hunk.content}`}>
                    <div
                      style={{
                        background: 'var(--bui-bg-info)',
                        color: 'var(--bui-fg-secondary)',
                        padding: '0 8px',
                      }}
                    >
                      {hunk.content}
                    </div>
                  </Decoration>,
                  <Hunk key={hunk.content} hunk={hunk} />,
                ])
              }
            </Diff>
          ) : (
            <Flex p="2">
              <Text>
                {change.kind === 'added' ? 'Created empty' : 'No difference'}
              </Text>
            </Flex>
          )}
        </div>
      )}
    </section>
  );
};

/** Shows changes like `git diff`, below a heading for each source. */
export const ChangeDiffView = (props: { diffs: ChangeDiff[] }) => {
  const { diffs } = props;
  const [viewType, setViewType] = useState<ViewType>('unified');
  const sources = [...new Set(diffs.map(({ source }) => source))];
  return (
    <Flex direction="column" gap="4">
      <Flex justify="end">
        <ToggleButtonGroup
          aria-label="Layout of the changes"
          selectionMode="single"
          disallowEmptySelection
          selectedKeys={[viewType]}
          onSelectionChange={keys => setViewType([...keys][0] as ViewType)}
        >
          <ToggleButton id="unified">Unified</ToggleButton>
          <ToggleButton id="split">Split</ToggleButton>
        </ToggleButtonGroup>
      </Flex>
      {sources.map(source => (
        <Flex key={source} direction="column" gap="2">
          <Text as="h3" variant="title-x-small">
            {source}
          </Text>
          {diffs
            .filter(diff => diff.source === source)
            .map(diff => (
              <FileDiff key={diff.name} change={diff} viewType={viewType} />
            ))}
        </Flex>
      ))}
    </Flex>
  );
};

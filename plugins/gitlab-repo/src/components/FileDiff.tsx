import { Badge, Box, Flex, Text } from '@backstage/ui';
import type { MergeRequestChange } from '@internal/backstage-plugin-gitlab-repo-common';

const BACKGROUNDS: Record<string, string> = {
  '+': 'rgba(46, 160, 67, 0.2)',
  '-': 'rgba(248, 81, 73, 0.2)',
  '@': 'rgba(128, 128, 128, 0.2)',
};

/** Shows the unified diff of one file. */
export const FileDiff = (props: { change: MergeRequestChange }) => {
  const { diff, kind, newPath, oldPath } = props.change;
  return (
    <Box>
      <Flex align="center" gap="2">
        <Text weight="bold">
          {kind === 'renamed' ? `${oldPath} → ${newPath}` : newPath}
        </Text>
        <Badge>{kind}</Badge>
      </Flex>
      {diff ? (
        <pre style={{ overflowX: 'auto', margin: '8px 0 0' }}>
          {diff
            .replace(/\n$/, '')
            .split('\n')
            .map((line, i) => (
              <div
                key={i}
                style={{
                  background: BACKGROUNDS[line[0]],
                  minWidth: 'max-content',
                }}
              >
                {line || ' '}
              </div>
            ))}
        </pre>
      ) : (
        <Text color="secondary">
          {diff === undefined
            ? 'This change is too large to show here.'
            : 'There is no text to compare.'}
        </Text>
      )}
    </Box>
  );
};

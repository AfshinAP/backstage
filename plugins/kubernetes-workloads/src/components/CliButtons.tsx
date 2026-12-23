import { Button, Flex, Menu, MenuItem, MenuTrigger, Text } from '@backstage/ui';
import {
  CLI_TOOLS,
  type CliAccess,
  type CliTool,
} from '@internal/backstage-plugin-kubernetes-workloads-common';

const describe = ({ namespaces }: CliAccess) =>
  namespaces
    .map(({ namespace, level }) => `${namespace} (${level})`)
    .join(', ');

/** Opens kubectl and k9s. Shows nothing if the user may not use them. */
export const CliButtons = (props: {
  access: CliAccess[];
  onOpen: (tool: CliTool, cluster: string) => void;
}) => {
  const { access, onOpen } = props;
  if (!access.length) return null;
  const [first, ...others] = access;
  return (
    <Flex align="center" gap="2">
      {CLI_TOOLS.map(tool =>
        others.length ? (
          <MenuTrigger key={tool}>
            <Button variant="secondary">{tool}</Button>
            <Menu>
              {access.map(entry => (
                <MenuItem
                  key={entry.cluster}
                  onAction={() => onOpen(tool, entry.cluster)}
                >
                  {`${entry.cluster}: ${describe(entry)}`}
                </MenuItem>
              ))}
            </Menu>
          </MenuTrigger>
        ) : (
          <Button
            key={tool}
            variant="secondary"
            onPress={() => onOpen(tool, first.cluster)}
          >
            {tool}
          </Button>
        ),
      )}
      {!others.length && <Text color="secondary">{describe(first)}</Text>}
    </Flex>
  );
};

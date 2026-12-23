import { useState, type ReactNode } from 'react';
import {
  RELATION_HAS_PART,
  stringifyEntityRef,
  type Entity,
} from '@backstage/catalog-model';
import { Progress, ResponseErrorPanel } from '@backstage/core-components';
import {
  coreExtensionData,
  type FrontendPlugin,
} from '@backstage/frontend-plugin-api';
import {
  EntityProvider,
  useEntity,
  useRelatedEntities,
} from '@backstage/plugin-catalog-react';
import type { EntityContentBlueprint } from '@backstage/plugin-catalog-react/alpha';
import { MenuItem, TextField, Typography } from '@material-ui/core';

type Configured = (entity: Entity) => boolean;

function SystemDeploymentContent({
  configured,
  children,
}: {
  configured: Configured;
  children: ReactNode;
}) {
  const { entity: system } = useEntity();
  const { entities, loading, error } = useRelatedEntities(system, {
    type: RELATION_HAS_PART,
    kind: 'component',
  });
  const [selectedRef, setSelectedRef] = useState('');
  if (loading) return <Progress />;
  if (error) return <ResponseErrorPanel error={error} />;
  const members = [...(entities ?? [])].sort((a, b) =>
    stringifyEntityRef(a).localeCompare(stringifyEntityRef(b)),
  );
  const targets = [system, ...members].filter(configured);
  if (!targets.length) {
    return (
      <Typography>
        No deployment is configured for this System or its Components.
      </Typography>
    );
  }
  const selected =
    targets.find(e => stringifyEntityRef(e) === selectedRef) ?? targets[0];
  const ref = stringifyEntityRef(selected);
  return (
    <>
      <TextField
        select
        label="Deployment source"
        value={ref}
        fullWidth
        margin="normal"
        onChange={event => setSelectedRef(event.target.value)}
      >
        {targets.map(target => {
          const value = stringifyEntityRef(target);
          return (
            <MenuItem key={value} value={value}>
              {value}
            </MenuItem>
          );
        })}
      </TextField>
      <EntityProvider key={ref} entity={selected}>
        {children}
      </EntityProvider>
    </>
  );
}

export function systemDeploymentTab(
  plugin: FrontendPlugin,
  extensionId: string,
  configured: Configured,
  decorate: (content: ReactNode) => ReactNode = content => content,
) {
  // Community packages publish the generic plugin type without typed extension IDs.
  const tabs = plugin as typeof plugin & {
    getExtension(id: string): ReturnType<typeof EntityContentBlueprint.make>;
  };
  return tabs.getExtension(extensionId).override({
    *factory(originalFactory) {
      const content = originalFactory({
        params: { filter: entity => entity.kind.toLowerCase() === 'system' },
      });
      for (const output of content) {
        if (output.id === coreExtensionData.reactElement.id) {
          yield coreExtensionData.reactElement(
            <SystemDeploymentContent configured={configured}>
              {decorate(content.get(coreExtensionData.reactElement))}
            </SystemDeploymentContent>,
          );
        } else yield output;
      }
    },
  });
}

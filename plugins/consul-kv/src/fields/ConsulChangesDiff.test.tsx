import { renderInTestApp } from '@backstage/frontend-test-utils';
import { screen, within } from '@testing-library/react';
import { api, entityRef, info, resetApi } from '../__testUtils__';
import { consulKvApiRef } from '../api';
import { ConsulChangesDiff } from './ConsulChangesDiff';

it('compares drafts with the values in Consul', async () => {
  resetApi();
  api.listComponents.mockResolvedValue([{ entityRef, title: 'web', info }]);
  const change = { component: entityRef, value: 'a: 2' };
  const consul = {
    system: 'system:default/shop',
    changes: [
      { ...change, key: 'config', action: 'update', modifyIndex: 10 },
      { ...change, key: 'new', action: 'create' },
    ],
  };
  renderInTestApp(
    <ConsulChangesDiff
      {...({ formContext: { formData: { consul } }, uiSchema: {} } as any)}
    />,
    { apis: [[consulKvApiRef, api]] },
  );
  const region = await screen.findByRole('region', { name: 'apps/web/config' });
  const rows = within(region).getAllByRole('row');
  expect(rows.map(row => row.textContent?.trim()).slice(1)).toEqual([
    '1 −a: 1',
    '1 +a: 2',
  ]);
  expect(
    screen.getByRole('region', { name: 'apps/web/new' }),
  ).toHaveTextContent('New');
  expect(api.getValue).toHaveBeenCalledTimes(1);
});

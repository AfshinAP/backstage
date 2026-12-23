import { renderInTestApp } from '@backstage/frontend-test-utils';
import { SecretsContextProvider } from '@backstage/plugin-scaffolder-react';
import { screen } from '@testing-library/react';
import { api, entityRef, info, resetApi } from '../__testUtils__';
import { vaultKvApiRef } from '../api';
import { VaultChangesDiff } from './VaultChangesDiff';

const vault = {
  system: 'system:default/shop',
  changes: [
    {
      component: entityRef,
      path: 'db',
      action: 'update',
      currentVersion: 3,
      fields: ['pw'],
    },
  ],
};
const render = (vaultChanges: string) =>
  renderInTestApp(
    <SecretsContextProvider initialSecrets={{ vaultChanges }}>
      <VaultChangesDiff
        {...({ formContext: { formData: { vault } }, uiSchema: {} } as any)}
      />
    </SecretsContextProvider>,
    { apis: [[vaultKvApiRef, api]] },
  );

beforeEach(() => {
  resetApi();
  api.listComponents.mockResolvedValue([{ entityRef, title: 'web', info }]);
});

it('shows changed fields without values', async () => {
  const data = { host: 'localhost', pw: 's3cret' };
  render(JSON.stringify([{ component: entityRef, path: 'db', data }]));
  const region = await screen.findByRole('region', { name: 'apps/web/db' });
  expect(region).toHaveTextContent('pw: •••••••• (new value)');
  expect(region).not.toHaveTextContent('s3cret');
  expect(region).not.toHaveTextContent('localhost');
});

it('tells that values are missing', async () => {
  render('');
  expect(
    await screen.findByText('The values of db are missing'),
  ).toBeInTheDocument();
});

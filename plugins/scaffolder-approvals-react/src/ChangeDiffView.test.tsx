import { renderInTestApp } from '@backstage/frontend-test-utils';
import {
  createMaskedDiff,
  createTextDiff,
} from '@internal/backstage-plugin-scaffolder-approvals-common';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ChangeDiffView } from './ChangeDiffView';
import { ChangePreview } from './ChangePreview';

const helm = createTextDiff({
  source: 'Helm values',
  name: 'prod/values.yaml',
  before: '-- x\nreplicas: 1\r\nend',
  after: '++ y\nreplicas: 2\r\nend',
});
const file = (name: string) => screen.findByRole('region', { name });

it('shows changed lines with their numbers, in both layouts', async () => {
  renderInTestApp(<ChangeDiffView diffs={[helm]} />);
  const region = await file('prod/values.yaml');
  expect(screen.getByText('Helm values')).toBeInTheDocument();
  expect(within(region).getByText('+2')).toBeInTheDocument();
  expect(within(region).getByText('−2')).toBeInTheDocument();
  const rows = () =>
    within(region)
      .getAllByRole('row')
      .map(row => row.textContent?.replace(/\r\s*/g, '').trim());
  expect(rows()).toEqual([
    '@@ -1,3 +1,3 @@',
    '1 −-- x',
    '2 −replicas: 1',
    '1 +++ y',
    '2 +replicas: 2',
    '33end',
  ]);
  await userEvent.click(screen.getByRole('radio', { name: 'Split' }));
  expect(rows()).toEqual([
    '@@ -1,3 +1,3 @@',
    '1 −-- x1 +++ y',
    '2 −replicas: 12 +replicas: 2',
    '3end3end',
  ]);
});

it('closes files, and starts with large ones closed', async () => {
  const large = createTextDiff({
    source: 'Consul',
    name: 'large',
    before: undefined,
    after: 'line\n'.repeat(501),
  });
  renderInTestApp(<ChangeDiffView diffs={[helm, large]} />);
  expect(within(await file('large')).queryByRole('table')).toBeNull();
  await userEvent.click(screen.getByRole('button', { name: 'Show large' }));
  expect(within(await file('large')).getByRole('table')).toBeInTheDocument();
  await userEvent.click(
    screen.getByRole('button', { name: 'Hide prod/values.yaml' }),
  );
  expect(
    within(await file('prod/values.yaml')).queryByRole('table'),
  ).toBeNull();
});

it('shows hidden, equal and empty values', async () => {
  const consul = (name: string, before: string | undefined) =>
    createTextDiff({ source: 'Consul', name, before, after: '' });
  renderInTestApp(
    <ChangeDiffView
      diffs={[
        createMaskedDiff({
          source: 'Vault',
          name: 'db',
          before: undefined,
          after: { pw: 'x' },
        }),
        consul('same', ''),
        consul('empty', undefined),
      ]}
    />,
  );
  const vault = within(await file('db'));
  expect(vault.getByText('pw: ••••••••')).toBeInTheDocument();
  expect(vault.getByText('Values are hidden.')).toBeInTheDocument();
  expect(
    within(await file('same')).getByText('No difference'),
  ).toBeInTheDocument();
  expect(
    within(await file('empty')).getByText('Created empty'),
  ).toBeInTheDocument();
});

it('loads a preview, or tells what went wrong', async () => {
  renderInTestApp(
    <>
      <ChangePreview title="Helm" cacheKey="a" load={async () => [helm]} />
      <ChangePreview
        title="Consul changes"
        cacheKey="b"
        load={async () => {
          throw new Error('no access');
        }}
      />
    </>,
  );
  expect(await file('prod/values.yaml')).toBeInTheDocument();
  expect(
    await screen.findByText('Could not load Consul changes'),
  ).toBeInTheDocument();
  expect(screen.getByText('no access')).toBeInTheDocument();
});

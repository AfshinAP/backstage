import { workloadsPermissions } from './permissions';

it('has no actions, so that general catalog policies do not include them', () => {
  expect(workloadsPermissions).toHaveLength(8);
  for (const { attributes } of workloadsPermissions) {
    expect(attributes).toEqual({});
  }
});

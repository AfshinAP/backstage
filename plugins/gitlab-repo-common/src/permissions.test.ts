import { gitlabRepoPermissions } from './permissions';

it('is not included in general catalog policies', () => {
  expect(gitlabRepoPermissions.map(p => p.attributes.action)).toEqual(
    gitlabRepoPermissions.map(() => undefined),
  );
});

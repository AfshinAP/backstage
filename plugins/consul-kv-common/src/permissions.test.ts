import { consulKvPermissions } from './permissions';

it('is not included in general catalog policies', () => {
  expect(consulKvPermissions.map(p => p.attributes.action)).toEqual(
    consulKvPermissions.map(() => undefined),
  );
});

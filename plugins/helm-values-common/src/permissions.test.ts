import { helmValuesUpdatePermission } from './permissions';

it('is not included in general catalog policies', () => {
  expect(helmValuesUpdatePermission.attributes.action).toBeUndefined();
});

import { validateKey } from './keys';

it.each(['a', 'a/b.yaml', 'a/', '...', 'a b/ü%2e'])('accepts %j', key => {
  expect(validateKey(key)).toBeUndefined();
});

it.each([
  '',
  '/',
  '/a',
  'a//b',
  'a//',
  '.',
  '../a',
  'a/..',
  'a/./b',
  'a\n',
  '\ud800',
])('refuses %j', key => {
  expect(validateKey(key)).toEqual(expect.any(String));
});

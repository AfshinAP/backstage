import { validateData } from './data';
import { validatePath } from './paths';
import { vaultKvPermissions } from './permissions';

it.each(['a', 'a/b', 'a/', '...', 'a b/ü%2e'])('accepts the path %j', path => {
  expect(validatePath(path)).toBeUndefined();
});

it.each(['', '/', '/a', 'a//b', '.', '../a', 'a/..', 'a/./b', 'a\n', '\ud800'])(
  'refuses the path %j',
  path => {
    expect(validatePath(path)).toEqual(expect.any(String));
  },
);

it.each(['{}', '{"a":"b","n":{"x":[1,null,1.5]}}', '{"a":9007199254740991}'])(
  'accepts the data %s',
  json => {
    expect(validateData(JSON.parse(json))).toBeUndefined();
  },
);

it.each(['{"":"x"}', '{"a":9007199254740993}', '{"a":[{"b":1e999}]}'])(
  'refuses the data %s',
  json => {
    expect(validateData(JSON.parse(json))).toEqual(expect.any(String));
  },
);

it('limits the size in bytes', () => {
  expect(validateData({ a: 'ü'.repeat(512 * 1024) })).toContain('1024 KB');
});

it('is not included in general catalog policies', () => {
  expect(vaultKvPermissions.map(p => p.attributes.action)).toEqual(
    vaultKvPermissions.map(() => undefined),
  );
});

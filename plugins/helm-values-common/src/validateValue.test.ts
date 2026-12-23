import { helmValuesConfigSchema } from './config';
import { validateValue } from './validateValue';

describe('validateValue', () => {
  it.each([
    [{ type: 'integer', minimum: 1, maximum: 5 }, 3, undefined],
    [{ type: 'integer', minimum: 1 }, 0, 'must be at least 1'],
    [{ type: 'integer', maximum: 5 }, 6, 'must be at most 5'],
    [{ type: 'integer' }, 1.5, 'must be a whole number'],
    [{ type: 'integer' }, '3', 'must be a whole number'],
    [{ type: 'number' }, NaN, 'must be a number'],
    [{ type: 'boolean' }, 'true', 'must be true or false'],
    [{ type: 'string', pattern: '^v\\d+$' }, 'v1', undefined],
    [{ type: 'string', pattern: '^v\\d+$' }, 'x', 'must match ^v\\d+$'],
    [{ type: 'string', enum: ['a', 'b'] }, 'c', 'must be one of: a, b'],
    [
      { type: 'string' },
      'a\n/merge',
      'must not contain line breaks or control characters',
    ],
  ] as const)('checks %j with %j', (key, value, expected) => {
    expect(validateValue({ path: ['a'], ...key } as any, value)).toBe(expected);
  });
});

describe('helmValuesConfigSchema', () => {
  const config = (path: string) => ({
    version: 1,
    system: 'system:default/a',
    files: [
      {
        path,
        argocd: { instance: 'i', app: 'a' },
        keys: [{ path: ['a'], type: 'string' }],
      },
    ],
  });

  it('accepts a relative YAML path', () => {
    expect(
      helmValuesConfigSchema.safeParse(config('envs/values.yaml')).success,
    ).toBe(true);
  });

  it.each(['../values.yaml', '/values.yaml', 'a//b.yaml', '.gitlab-ci.txt'])(
    'rejects the path %s',
    path => {
      expect(helmValuesConfigSchema.safeParse(config(path)).success).toBe(
        false,
      );
    },
  );
});

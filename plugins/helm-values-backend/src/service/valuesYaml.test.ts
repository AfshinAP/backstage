import { readValues, writeValues } from './valuesYaml';

const content = `# Managed by the payments team
replicaCount: 2 # per zone

image:
    repository: 'nginx'
    tag: v1   # bumped by CI
flags: [a,   b]
empty:
shared: &shared warn
logLevel: *shared
`;

describe('writeValues', () => {
  it('changes only the values and keeps comments and formatting', () => {
    const result = writeValues(
      content,
      [
        { path: ['replicaCount'], value: 10 },
        { path: ['image', 'tag'], value: 'v2' },
      ],
      'values.yaml',
    );
    expect(result).toBe(
      content
        .replace('replicaCount: 2', 'replicaCount: 10')
        .replace('tag: v1', 'tag: "v2"'),
    );
  });

  it('keeps text as text when it looks like another type', () => {
    for (const value of ['yes', '1.10', 'null', 'a: b #c']) {
      const result = writeValues(
        content,
        [{ path: ['image', 'tag'], value }],
        'values.yaml',
      );
      expect(result).toContain(`tag: ${JSON.stringify(value)}`);
      expect(readValues(result, [['image', 'tag']], 'v')).toEqual([value]);
    }
  });

  it('adds keys that are missing or empty', () => {
    const result = writeValues(
      content,
      [
        { path: ['empty'], value: 'x' },
        { path: ['ingress', 'enabled'], value: true },
      ],
      'values.yaml',
    );
    expect(
      readValues(result, [['empty'], ['ingress', 'enabled']], 'v'),
    ).toEqual(['x', true]);
    expect(result).toContain('# bumped by CI');
  });

  it('refuses values that are shared through anchors', () => {
    for (const path of [['shared'], ['logLevel']]) {
      expect(() => writeValues(content, [{ path, value: 'x' }], 'v')).toThrow(
        /anchor or alias/,
      );
    }
  });

  it('refuses to add a key below a single value', () => {
    expect(() =>
      writeValues(content, [{ path: ['replicaCount', 'a'], value: 1 }], 'v'),
    ).toThrow(/not a map/);
  });
});

describe('readValues', () => {
  it('returns null for unset keys and resolves aliases', () => {
    expect(
      readValues(content, [['nope'], ['empty'], ['logLevel']], 'v'),
    ).toEqual([null, null, 'warn']);
  });

  it('refuses maps and invalid YAML', () => {
    expect(() => readValues(content, [['image']], 'v')).toThrow(
      /not a single value/,
    );
    expect(() => readValues('a: [', [['a']], 'v')).toThrow(/not valid YAML/);
  });
});

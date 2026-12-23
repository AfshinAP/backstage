import { createMaskedDiff, createTextDiff } from './diff';

const text = (before: string | undefined, after: string) =>
  createTextDiff({ source: 'Consul', name: 'a b', before, after });

describe('createTextDiff', () => {
  it('shows changed lines with a few lines around them', () => {
    const lines = Array.from({ length: 20 }, (_, i) => `line ${i + 1}`);
    const before = `${lines.join('\n')}\n`;
    const { kind, patch } = text(before, before.replace('line 10\n', 'new\n'));
    expect(kind).toBe('changed');
    expect(patch.split('\n').slice(3)).toEqual([
      '@@ -7,7 +7,7 @@',
      ' line 7',
      ' line 8',
      ' line 9',
      '-line 10',
      '+new',
      ' line 11',
      ' line 12',
      ' line 13',
    ]);
  });

  it('shows new and unchanged text', () => {
    expect(text(undefined, 'a')).toMatchObject({
      kind: 'added',
      patch: expect.stringContaining('new file mode'),
    });
    expect(text('a', 'a').patch).toBe('');
  });

  it('shows a change of the last line break', () => {
    expect(text('a', 'a\n').patch).toContain(
      '-a\n\\ No newline at end of file\n+a',
    );
  });

  it('handles large texts that have nothing in common', () => {
    const make = (name: string) =>
      Array.from({ length: 5000 }, (_, i) => `${name}${i}\n`).join('');
    const { patch } = text(make('a'), make('b'));
    expect(patch).toContain('@@ -1,5000 +1,5000 @@');
    expect(patch.split('\n').filter(line => /^[+-]\w/.test(line))).toHaveLength(
      10000,
    );
  });
});

describe('createMaskedDiff', () => {
  it('shows names of fields and never values', () => {
    const diff = createMaskedDiff({
      source: 'Vault',
      name: 'db',
      before: { host: 'h-1', old: 'o-1', pw: 'p-1' },
      after: { host: 'h-1', pw: 'p-2', user: 'u-1' },
    });
    expect(diff.patch.split('\n').slice(3)).toEqual([
      '@@ -1,3 +1,3 @@',
      ' host: ••••••••',
      '-old: ••••••••',
      '-pw: ••••••••',
      '+pw: •••••••• (new value)',
      '+user: ••••••••',
    ]);
    expect(JSON.stringify(diff)).not.toMatch(/[hopu]-\d/);
  });

  it('handles new and unchanged secrets, and odd names', () => {
    const make = (before: any, after: any) =>
      createMaskedDiff({ source: 'Vault', name: 'x', before, after });
    expect(make(undefined, { a: 1 }).kind).toBe('added');
    expect(make({ a: 1 }, { a: 1 }).patch).toBe('');
    expect(make({ a: 1 }, { a: '1' }).patch).toContain('new value');
    expect(make({}, { 'a\n-b': 1 }).patch).toContain('+"a\\n-b": ');
  });
});

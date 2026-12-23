import helmValuesPlugin from '.';

describe('helm-values', () => {
  it('is the default export and provides both form fields', () => {
    expect(helmValuesPlugin.pluginId).toBe('helm-values');
    for (const name of [
      'accessible-system-picker',
      'helm-values-editor',
      'helm-values-diff',
    ]) {
      expect(
        helmValuesPlugin.getExtension(
          `scaffolder-form-field:helm-values/${name}` as any,
        ),
      ).toBeDefined();
    }
  });
});

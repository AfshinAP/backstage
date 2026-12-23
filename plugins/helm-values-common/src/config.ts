import { z } from 'zod';

/** Annotation on a System that points to its helm-values config file. */
export const HELM_VALUES_CONFIG_ANNOTATION = 'helm-values/config-url';

const valueSchema = z.union([z.string(), z.number(), z.boolean()]);

const keySchema = z
  .object({
    path: z.array(z.string().min(1)).min(1),
    title: z.string().optional(),
    description: z.string().optional(),
    type: z.enum(['string', 'integer', 'number', 'boolean']),
    enum: z.array(valueSchema).min(1).optional(),
    minimum: z.number().optional(),
    maximum: z.number().optional(),
    pattern: z.string().optional(),
  })
  .strict()
  .superRefine((key, ctx) => {
    if (key.pattern !== undefined) {
      try {
        RegExp(key.pattern);
      } catch {
        ctx.addIssue({
          code: 'custom',
          path: ['pattern'],
          message: 'is not a valid regular expression',
        });
      }
    }
  });

const filePathSchema = z
  .string()
  .regex(/\.ya?ml$/, 'must be a .yaml or .yml file')
  .refine(
    path =>
      !path.includes('\\') &&
      path.split('/').every(part => !['', '.', '..'].includes(part)),
    'must be a relative path inside the repository',
  );

const hasDuplicates = (items: string[]) => new Set(items).size < items.length;

/** Schema of the helm-values config file kept in each GitLab project. */
export const helmValuesConfigSchema = z
  .object({
    version: z.literal(1),
    system: z.string().min(1),
    files: z
      .array(
        z
          .object({
            path: filePathSchema,
            title: z.string().optional(),
            argocd: z
              .object({
                instance: z.string().min(1),
                app: z.string().min(1),
                appNamespace: z.string().min(1).optional(),
              })
              .strict(),
            keys: z
              .array(keySchema)
              .min(1)
              .refine(
                keys => !hasDuplicates(keys.map(k => JSON.stringify(k.path))),
                'lists the same key more than once',
              ),
          })
          .strict(),
      )
      .min(1)
      .refine(
        files => !hasDuplicates(files.map(f => f.path)),
        'lists the same file more than once',
      ),
  })
  .strict();

export type HelmValuesConfig = z.infer<typeof helmValuesConfigSchema>;
export type HelmValuesKey = z.infer<typeof keySchema>;
export type HelmValue = z.infer<typeof valueSchema>;

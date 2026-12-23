import { Progress } from '@backstage/frontend-plugin-api';
import { type ComponentProps, lazy, Suspense } from 'react';

const CodeEditor = lazy(() =>
  import('./CodeEditor').then(m => ({ default: m.CodeEditor })),
);

/** Loads CodeMirror only when it is needed. */
export const JsonEditor = (props: ComponentProps<typeof CodeEditor>) => (
  <Suspense fallback={<Progress />}>
    <CodeEditor {...props} />
  </Suspense>
);

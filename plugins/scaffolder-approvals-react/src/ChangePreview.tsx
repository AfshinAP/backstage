import { Alert } from '@backstage/ui';
import type { ChangeDiff } from '@internal/backstage-plugin-scaffolder-approvals-common';
import { useEffect, useState } from 'react';
import { ChangeDiffView } from './ChangeDiffView';

/**
 * Loads and shows changes in the form of a template. Shows nothing if there are
 * none.
 */
export const ChangePreview = (props: {
  /** Names the changes, such as `Consul changes`. */
  title: string;
  /** Changes when the result of `load` does. */
  cacheKey: string;
  load: () => Promise<ChangeDiff[]>;
}) => {
  const { title, cacheKey, load } = props;
  const [result, setResult] = useState<{
    cacheKey: string;
    diffs?: ChangeDiff[];
    error?: Error;
  }>();

  useEffect(() => {
    let isCurrent = true;
    const show = (value: { diffs?: ChangeDiff[]; error?: Error }) => {
      if (isCurrent) setResult({ cacheKey, ...value });
    };
    load().then(
      diffs => show({ diffs }),
      error => show({ error }),
    );
    return () => {
      isCurrent = false;
    };
    // `load` is a new function each time.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cacheKey]);

  if (result?.cacheKey !== cacheKey) {
    return <Alert status="info" isPending title={`Loading ${title}`} />;
  }
  if (result.error) {
    return (
      <Alert
        status="danger"
        icon
        title={`Could not load ${title}`}
        description={result.error.message}
      />
    );
  }
  return result.diffs?.length ? <ChangeDiffView diffs={result.diffs} /> : null;
};

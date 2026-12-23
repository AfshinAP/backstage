import { Fragment, ReactNode, useState, useEffect, useRef } from 'react';
import {
  useApi,
  fetchApiRef,
  discoveryApiRef,
} from '@backstage/frontend-plugin-api';
import { stringifyEntityRef } from '@backstage/catalog-model';
import { useEntity } from '@backstage/plugin-catalog-react';
import { usePermission } from '@backstage/plugin-permission-react';
import { useAsyncRetry } from 'react-use';
import {
  Box,
  Button,
  Checkbox,
  Dialog,
  DialogTitle,
  DialogContent,
  DialogActions,
  FormControlLabel,
  LinearProgress,
  MenuItem,
  TextField,
  Typography,
  List,
  ListItem,
  ListItemText,
} from '@material-ui/core';
import {
  ArgoTarget,
  ArgoResource,
  syncPermission,
  Preview,
  resourceKey,
  SyncStatus,
} from '@internal/backstage-plugin-argocd-operations-common';

function label(t: ArgoTarget) {
  return [t.instance, t.appNamespace, t.app].filter(Boolean).join(' / ');
}
function describe(r: ArgoResource) {
  return [r.group || 'core', r.kind, r.namespace || '(cluster)', r.name].join(
    ' / ',
  );
}

export function Operations({ children }: { children: ReactNode }) {
  const { entity } = useEntity();
  const entityRef = stringifyEntityRef(entity);
  return (
    <Toolbar key={entityRef} entityRef={entityRef}>
      {children}
    </Toolbar>
  );
}

function Toolbar({
  entityRef,
  children,
}: {
  entityRef: string;
  children: ReactNode;
}) {
  const { allowed, loading } = usePermission({ permission: syncPermission });
  const discovery = useApi(discoveryApiRef);
  const api = useApi(fetchApiRef);
  const [index, setIndex] = useState(0);
  const [version, setVersion] = useState(0);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [preview, setPreview] = useState<Preview>();
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  async function request<T>(
    path: string,
    params: Record<string, string> = {},
    body?: unknown,
  ): Promise<T> {
    const base = await discovery.getBaseUrl('backstage-community-argocd');
    const query = new URLSearchParams({ entityRef, ...params });
    const response = await api.fetch(
      `${base}/operations/${path}?${query}`,
      body
        ? {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
          }
        : {},
    );
    if (!response.ok)
      throw new Error(
        (await response.json().catch(() => null))?.error?.message ||
          `Argo CD request failed (${response.status})`,
      );
    return response.json();
  }
  const apps = useAsyncRetry(
    () => request<ArgoTarget[]>('applications'),
    [entityRef],
  );
  const target = apps.value?.[index];
  async function run(action: () => Promise<void>) {
    setBusy(true);
    setMessage('');
    try {
      await action();
    } catch (e) {
      setMessage(String(e));
    } finally {
      setBusy(false);
    }
  }
  async function refresh() {
    await request('refresh', target, {});
    setVersion(v => v + 1);
    setMessage('Application refreshed.');
  }
  async function sync(resources: ArgoResource[]) {
    setPreview(undefined);
    const { operationId } = await request<{ operationId: string }>(
      'sync',
      target,
      { resources, revisions: preview?.revisions },
    );
    setMessage('Sync requested…');
    setVersion(v => v + 1);
    for (let i = 0; i < 60; i++) {
      await new Promise(resolve => setTimeout(resolve, 3000));
      if (!mounted.current) return;
      const status = await request<SyncStatus>('status', {
        ...target,
        operationId,
      });
      setMessage(`Sync: ${status.phase} ${status.message ?? ''}`);
      if (['Succeeded', 'Failed', 'Error'].includes(status.phase)) {
        setVersion(v => v + 1);
        return;
      }
    }
    setMessage(
      'Sync result unavailable. Refresh to check the application before retrying.',
    );
  }
  return (
    <>
      <Box
        mb={2}
        display="flex"
        alignItems="center"
        flexWrap="wrap"
        gridGap={12}
      >
        {apps.error ? (
          <Button onClick={apps.retry}>Retry loading applications</Button>
        ) : null}
        {apps.value?.length === 0 && (
          <Typography>No matching applications</Typography>
        )}
        {target && (
          <TextField
            select
            label="Application"
            value={index}
            disabled={busy}
            onChange={e => {
              setIndex(Number(e.target.value));
              setMessage('');
            }}
          >
            {apps.value?.map((t, i) => (
              <MenuItem key={label(t)} value={i}>
                {label(t)}
              </MenuItem>
            ))}
          </TextField>
        )}
        <Button
          variant="outlined"
          disabled={!target || busy}
          onClick={() => run(refresh)}
        >
          Refresh
        </Button>
        {!loading && allowed && (
          <Button
            color="primary"
            variant="contained"
            disabled={!target || busy}
            onClick={() =>
              run(async () =>
                setPreview(await request<Preview>('resources', target)),
              )
            }
          >
            Sync
          </Button>
        )}
        <Typography role="status">{apps.error?.message || message}</Typography>
      </Box>
      {(busy || apps.loading) && <LinearProgress />}
      {preview && target && allowed && (
        <Selection
          preview={preview}
          title={label(target)}
          close={() => setPreview(undefined)}
          submit={resources => run(() => sync(resources))}
        />
      )}
      <Fragment key={version}>{children}</Fragment>
    </>
  );
}

export function Selection({
  preview,
  title,
  close,
  submit,
}: {
  preview: Preview;
  title: string;
  close: () => void;
  submit: (resources: ArgoResource[]) => void;
}) {
  const { apply, prune, revisions } = preview;
  const [filter, setFilter] = useState('');
  const [checked, setChecked] = useState<string[]>([]);
  const all = checked.length > 0 && checked.length === apply.length;
  const visible = apply.filter(r =>
    describe(r).toLowerCase().includes(filter.toLowerCase()),
  );
  return (
    <Dialog
      open
      fullWidth
      maxWidth="md"
      onClose={close}
      aria-labelledby="sync-title"
    >
      <DialogTitle id="sync-title">Sync {title}</DialogTitle>
      <DialogContent dividers>
        <Typography>Revision: {revisions.join(', ')}</Typography>
        <Typography variant="body2">
          Selective sync skips hooks and creates no rollback history. Resources
          will not be deleted.
        </Typography>
        {preview.busy && (
          <Typography color="error">
            Another operation is in progress.
          </Typography>
        )}
        {apply.length === 0 ? (
          <Typography>No changes to apply.</Typography>
        ) : (
          <>
            <TextField
              fullWidth
              label="Filter resources"
              value={filter}
              onChange={e => setFilter(e.target.value)}
            />
            <FormControlLabel
              label={`Select all changed resources (${apply.length})`}
              control={
                <Checkbox
                  checked={all}
                  indeterminate={!all && checked.length > 0}
                  onChange={() => setChecked(all ? [] : apply.map(resourceKey))}
                />
              }
            />
            <List dense>
              {visible.map(r => {
                const key = resourceKey(r);
                const selected = checked.includes(key);
                return (
                  <ListItem
                    key={key}
                    button
                    onClick={() =>
                      setChecked(
                        selected
                          ? checked.filter(k => k !== key)
                          : [...checked, key],
                      )
                    }
                  >
                    <Checkbox
                      checked={selected}
                      tabIndex={-1}
                      inputProps={{ 'aria-label': describe(r) }}
                    />
                    <ListItemText primary={describe(r)} secondary="OutOfSync" />
                  </ListItem>
                );
              })}
            </List>
            {!visible.length && <Typography>No matching resources</Typography>}
          </>
        )}
        {!!prune.length && (
          <>
            <Typography>Requires pruning (excluded)</Typography>
            {prune.map(r => (
              <Typography key={resourceKey(r)}>{describe(r)}</Typography>
            ))}
          </>
        )}
      </DialogContent>
      <DialogActions>
        <Button onClick={close}>Cancel</Button>
        <Button
          color="primary"
          variant="contained"
          disabled={!checked.length || preview.busy}
          onClick={() =>
            submit(apply.filter(r => checked.includes(resourceKey(r))))
          }
        >
          Sync selected ({checked.length})
        </Button>
      </DialogActions>
    </Dialog>
  );
}

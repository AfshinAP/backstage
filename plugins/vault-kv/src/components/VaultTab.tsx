import { stringifyEntityRef } from '@backstage/catalog-model';
import {
  Progress,
  toastApiRef,
  useApi,
  useAppSearchParams,
} from '@backstage/frontend-plugin-api';
import { useEntity } from '@backstage/plugin-catalog-react';
import { Alert, Flex } from '@backstage/ui';
import useAsync from 'react-use/esm/useAsync';
import { vaultKvApiRef } from '../api';
import { parentFolder } from './paths';
import { CreateSecret, EditSecret, type SaveSecret } from './SecretForm';
import { SecretList } from './SecretList';
import { SecretView } from './SecretView';

/** The open folder, secret and version are kept in the URL, to be shared. */
export const VaultTab = () => {
  const entityRef = stringifyEntityRef(useEntity().entity);
  const api = useApi(vaultKvApiRef);
  const toastApi = useApi(toastApiRef);
  const [params, setParams] = useAppSearchParams();
  const info = useAsync(() => api.getInfo(entityRef), [api, entityRef]);

  if (info.error) {
    return (
      <Alert
        status="danger"
        icon
        title="The Vault secrets are not available"
        description={info.error.message}
      />
    );
  }
  if (!info.value) return <Progress />;

  const { can } = info.value;
  const secret = params.get('secret');
  const folder = params.get('folder') ?? '';
  const version = Number(params.get('version')) || undefined;
  const openFolder = (path: string) => setParams(path ? { folder: path } : {});
  const openSecret = (path: string) => setParams({ secret: path });

  const save: SaveSecret = async (path, data, current) => {
    if (current) {
      await api.updateSecret(entityRef, path, data, current.currentVersion);
    } else {
      await api.createSecret(entityRef, path, data);
    }
    toastApi.post({ title: `Saved ${path}`, timeout: 5000 });
  };

  let content;
  if (secret && params.has('edit') && can.update && can.reveal) {
    content = (
      <EditSecret
        key={secret}
        info={info.value}
        path={secret}
        onSave={save}
        onSaved={openSecret}
        onCancel={() => openSecret(secret)}
      />
    );
  } else if (secret) {
    content = (
      <SecretView
        key={secret}
        info={info.value}
        path={secret}
        version={version}
        onOpenVersion={number =>
          setParams({ secret, ...(number && { version: String(number) }) })
        }
        onEdit={() => setParams({ secret, edit: '' })}
        onClose={() => openFolder(parentFolder(secret))}
      />
    );
  } else if (params.has('create') && can.create) {
    content = (
      <CreateSecret
        info={info.value}
        folder={folder}
        onSave={save}
        onSaved={openSecret}
        onCancel={() => openFolder(folder)}
      />
    );
  } else {
    content = (
      <SecretList
        key={folder}
        info={info.value}
        folder={folder}
        onOpenFolder={openFolder}
        onOpenSecret={openSecret}
        onCreate={() => setParams({ folder, create: '' })}
      />
    );
  }
  return (
    <Flex key={entityRef} direction="column" gap="4">
      {content}
    </Flex>
  );
};

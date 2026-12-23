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
import { consulKvApiRef } from '../api';
import { KeyForm, type SaveKey } from './KeyForm';
import { KeyList } from './KeyList';
import { parentFolder } from './paths';

/** The open folder or key is kept in the URL, so it can be shared. */
export const ConsulTab = () => {
  const entityRef = stringifyEntityRef(useEntity().entity);
  const api = useApi(consulKvApiRef);
  const toastApi = useApi(toastApiRef);
  const [params, setParams] = useAppSearchParams();
  const info = useAsync(() => api.getInfo(entityRef), [api, entityRef]);

  if (info.error) {
    return (
      <Alert
        status="danger"
        icon
        title="The Consul keys are not available"
        description={info.error.message}
      />
    );
  }
  if (!info.value) return <Progress />;

  const key = params.get('key');
  const folder = params.get('folder') ?? '';
  const openFolder = (path: string) => setParams(path ? { folder: path } : {});

  const save: SaveKey = async (name, value, modifyIndex) => {
    if (modifyIndex === undefined) {
      await api.createKey(entityRef, name, value);
    } else {
      await api.updateKey(entityRef, name, value, modifyIndex);
    }
    toastApi.post({ title: `Saved ${name}`, timeout: 5000 });
  };

  let content;
  if (key) {
    content = (
      <KeyForm
        key={key}
        info={info.value}
        keyName={key}
        onSave={save}
        onClose={() => openFolder(parentFolder(key))}
      />
    );
  } else if (params.has('create') && info.value.can.create) {
    content = (
      <KeyForm
        info={info.value}
        folder={folder}
        onSave={save}
        onClose={() => openFolder(folder)}
      />
    );
  } else {
    content = (
      <KeyList
        key={folder}
        info={info.value}
        folder={folder}
        onOpenFolder={openFolder}
        onOpenKey={path => setParams({ key: path })}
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

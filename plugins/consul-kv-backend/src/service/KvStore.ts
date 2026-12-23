import type { AuditorService } from '@backstage/backend-plugin-api';
import {
  ConflictError,
  InputError,
  NotAllowedError,
  NotFoundError,
} from '@backstage/errors';
import {
  isFolder,
  type KvInfo,
  type KvList,
  type KvValue,
  MAX_VALUE_BYTES,
  validateKey,
} from '@internal/backstage-plugin-consul-kv-common';
import type { ConsulClient } from './ConsulClient';

type Options = KvInfo & {
  auditor: AuditorService;
  client: ConsulClient;
  userRef: string;
};

const CHANGED =
  'was changed or deleted by someone else in the meantime. Load the latest version first';

/**
 * The Consul folder of one Component, opened for one user. All keys are
 * relative to it, and nothing outside of it can be reached.
 */
export class KvStore {
  constructor(private readonly options: Options) {}

  get info(): KvInfo {
    const { entityRef, prefix, can } = this.options;
    return { entityRef, prefix, can };
  }

  /** Lists a folder. The empty string is the Component's own folder. */
  async list(folder: string): Promise<KvList> {
    const path = folder === '' ? this.options.prefix : this.folderPath(folder);
    const { keys, incomplete } = await this.options.client.list(path);
    const children = keys
      // An empty folder exists as a key with the name of the folder.
      .filter(key => key !== path && key.startsWith(path))
      .map(key => key.slice(this.options.prefix.length));
    return {
      folders: children.filter(isFolder),
      keys: children.filter(key => !isFolder(key)),
      incomplete,
    };
  }

  async get(key: string): Promise<KvValue> {
    const entry = await this.options.client.get(this.keyPath(key));
    if (!entry) throw new NotFoundError(`Key '${key}' does not exist`);
    return {
      key,
      value: decode(entry.value),
      modifyIndex: entry.modifyIndex,
    };
  }

  /** Creates a key, or an empty folder if the name ends with a slash. */
  async create(key: string, value: string): Promise<void> {
    this.require('create');
    const path = isFolder(key) ? this.folderPath(key) : this.keyPath(key);
    if (isFolder(key) && value !== '') {
      throw new InputError('A folder cannot have a value');
    }
    assertSize(value);
    await this.audited('key-create', path, async () => {
      const created = await this.options.client.put(path, value, {
        modifyIndex: 0,
      });
      if (!created) throw new ConflictError(`'${key}' already exists`);
    });
  }

  async update(key: string, value: string, modifyIndex: number): Promise<void> {
    this.require('update');
    const path = this.keyPath(key);
    assertSize(value);
    await this.audited('key-update', path, async () => {
      const current = await this.options.client.get(path);
      if (current?.modifyIndex !== modifyIndex) {
        throw new ConflictError(`'${key}' ${CHANGED}`);
      }
      if (decode(current.value) === undefined) {
        throw new InputError(
          `'${key}' is not text, so it cannot be edited here`,
        );
      }
      const updated = await this.options.client.put(path, value, {
        modifyIndex,
        // Consul would reset them to 0.
        flags: current.flags,
      });
      if (!updated) throw new ConflictError(`'${key}' ${CHANGED}`);
    });
  }

  async delete(key: string, modifyIndex: number): Promise<void> {
    this.require('delete');
    const path = this.keyPath(key);
    await this.audited('key-delete', path, async () => {
      if (!(await this.options.client.delete(path, modifyIndex))) {
        throw new ConflictError(`'${key}' ${CHANGED}`);
      }
    });
  }

  /** Deletes a folder with everything in it. */
  async deleteFolder(folder: string): Promise<void> {
    this.require('delete');
    const path = this.folderPath(folder);
    await this.audited('folder-delete', path, () =>
      this.options.client.deleteFolder(path),
    );
  }

  private keyPath(key: string): string {
    if (isFolder(key)) throw new InputError(`'${key}' is a folder`);
    return this.path(key);
  }

  private folderPath(folder: string): string {
    // Deleting is by prefix: without the slash, `a` would also delete `ab`.
    if (!isFolder(folder)) {
      throw new InputError(`Folder '${folder}' must end with a slash`);
    }
    return this.path(folder);
  }

  private path(key: string): string {
    const problem = validateKey(key);
    if (problem) throw new InputError(`Invalid key '${key}': ${problem}`);
    return `${this.options.prefix}${key}`;
  }

  private require(action: keyof KvInfo['can']) {
    const { can, entityRef } = this.options;
    if (!can[action]) {
      throw new NotAllowedError(
        `You are not allowed to ${action} Consul keys of ${entityRef}`,
      );
    }
  }

  /** Records who changed which key. Values may be secret, so never those. */
  private async audited(
    eventId: string,
    key: string,
    change: () => Promise<void>,
  ): Promise<void> {
    const { auditor, entityRef, userRef } = this.options;
    const event = await auditor.createEvent({
      eventId,
      severityLevel: 'medium',
      meta: { user: userRef, component: entityRef, key },
    });
    try {
      await change();
    } catch (error) {
      await event.fail({ error: error as Error });
      throw error;
    }
    await event.success();
  }
}

/** Returns undefined for anything that would not survive being edited. */
function decode(value: Buffer): string | undefined {
  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(
      value,
    );
  } catch {
    return undefined;
  }
}

function assertSize(value: string) {
  if (Buffer.byteLength(value) > MAX_VALUE_BYTES) {
    throw new InputError(
      `The value is larger than ${
        MAX_VALUE_BYTES / 1024
      } KB, the limit of Consul`,
    );
  }
}

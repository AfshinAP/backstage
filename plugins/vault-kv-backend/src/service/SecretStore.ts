import type { AuditorService } from '@backstage/backend-plugin-api';
import {
  ConflictError,
  InputError,
  NotAllowedError,
  NotFoundError,
} from '@backstage/errors';
import {
  hasInexactNumber,
  isFolder,
  type SecretData,
  type SecretDetails,
  type SecretFields,
  type SecretList,
  type SecretValue,
  validateData,
  validatePath,
  type VaultInfo,
  type VersionState,
} from '@internal/backstage-plugin-vault-kv-common';
import type { VaultClient, VaultMetadata } from './VaultClient';

type Options = {
  auditor: AuditorService;
  client: VaultClient;
  info: VaultInfo;
  userRef: string;
};

const PERMISSIONS = {
  delete: 'delete',
  undelete: 'delete',
  destroy: 'destroy',
} as const;

/**
 * The Vault folder of one Component, opened for one user. All paths are
 * relative to it, and nothing outside of it can be reached.
 */
export class SecretStore {
  constructor(private readonly options: Options) {}

  get info(): VaultInfo {
    return this.options.info;
  }

  /** Lists a folder. The empty string is the Component's own folder. */
  async list(folder: string): Promise<SecretList> {
    if (folder !== '' && !isFolder(folder)) {
      throw new InputError(`Folder '${folder}' must end with a slash`);
    }
    const path = folder === '' ? this.info.path : this.fullPath(folder);
    const children = (await this.options.client.list(path)).map(
      name => `${folder}${name}`,
    );
    return {
      folders: children.filter(isFolder),
      secrets: children.filter(child => !isFolder(child)),
    };
  }

  /** The history of a secret, without values. */
  async details(path: string): Promise<SecretDetails> {
    const metadata = await this.metadata(path);
    return {
      path,
      currentVersion: metadata.current_version,
      versions: Object.entries(metadata.versions ?? {})
        .map(([version, entry]) => ({
          version: Number(version),
          createdTime: entry.created_time,
          state: stateOf(entry),
        }))
        .sort((a, b) => b.version - a.version),
      customMetadata: metadata.custom_metadata ?? {},
    };
  }

  async fields(path: string, version: number): Promise<SecretFields> {
    const fields = await this.options.client.fields(
      this.secretPath(path),
      version,
    );
    if (!fields) throw noValue(path, version);
    return { fields };
  }

  /** Returns the values of one version. Every time is recorded. */
  async reveal(path: string, version: number): Promise<SecretValue> {
    this.require('reveal');
    return this.audited('secret-reveal', path, { version }, async () => ({
      path,
      version,
      data: await this.read(path, version),
    }));
  }

  async create(path: string, data: SecretData): Promise<void> {
    this.require('create');
    const fullPath = this.secretPath(path);
    assertData(data);
    await this.audited('secret-create', path, {}, async () => {
      if (!(await this.options.client.write(fullPath, data, 0))) {
        throw new ConflictError(
          `'${path}' already exists. If it is deleted, open it to bring it back`,
        );
      }
    });
  }

  /** Adds a version. Replaces all fields, as Vault does. */
  async update(
    path: string,
    data: SecretData,
    currentVersion: number,
  ): Promise<void> {
    // Without seeing the values, fields would be removed by accident.
    this.require('reveal');
    this.require('update');
    this.secretPath(path);
    assertData(data);
    await this.audited('secret-update', path, { currentVersion }, () =>
      this.addVersion(path, data, currentVersion),
    );
  }

  /** Adds a version with the values of an old one. */
  async restore(
    path: string,
    version: number,
    currentVersion: number,
  ): Promise<void> {
    this.require('update');
    this.secretPath(path);
    await this.audited(
      'secret-restore',
      path,
      { version, currentVersion },
      async () =>
        this.addVersion(path, await this.read(path, version), currentVersion),
    );
  }

  async changeVersions(
    action: 'delete' | 'undelete' | 'destroy',
    path: string,
    versions: number[],
  ): Promise<void> {
    this.require(PERMISSIONS[action]);
    const fullPath = this.secretPath(path);
    await this.audited(`version-${action}`, path, { versions }, () =>
      this.options.client.changeVersions(action, fullPath, versions),
    );
  }

  /** Removes a secret with its history. */
  async destroySecret(path: string): Promise<void> {
    this.require('destroy');
    const fullPath = this.secretPath(path);
    await this.audited('secret-destroy', path, {}, () =>
      this.options.client.destroySecret(fullPath),
    );
  }

  private async metadata(path: string): Promise<VaultMetadata> {
    const metadata = await this.options.client.metadata(this.secretPath(path));
    if (!metadata) throw new NotFoundError(`Secret '${path}' does not exist`);
    return metadata;
  }

  private async read(path: string, version: number): Promise<SecretData> {
    const data = await this.options.client.read(this.secretPath(path), version);
    if (!data) throw noValue(path, version);
    if (hasInexactNumber(data)) {
      throw new InputError(
        `'${path}' has a number that is too large to be handled exactly here. Use Vault itself for this secret`,
      );
    }
    return data;
  }

  private async addVersion(
    path: string,
    data: SecretData,
    currentVersion: number,
  ): Promise<void> {
    // Creating has its own permission, so the secret must exist already.
    const { current_version: latest } = await this.metadata(path);
    if (
      latest !== currentVersion ||
      !(await this.options.client.write(
        this.secretPath(path),
        data,
        currentVersion,
      ))
    ) {
      throw new ConflictError(
        `'${path}' was changed by someone else in the meantime. Load the latest version first`,
      );
    }
  }

  private secretPath(path: string): string {
    if (isFolder(path)) throw new InputError(`'${path}' is a folder`);
    return this.fullPath(path);
  }

  private fullPath(path: string): string {
    const problem = validatePath(path);
    if (problem) throw new InputError(`Invalid path '${path}': ${problem}`);
    return `${this.info.path}${path}`;
  }

  private require(action: keyof VaultInfo['can']) {
    if (!this.info.can[action]) {
      throw new NotAllowedError(
        `You are not allowed to ${action} Vault secrets of ${this.info.entityRef}`,
      );
    }
  }

  /** Records who did what with which secret, but never its values. */
  private async audited<T>(
    eventId: string,
    path: string,
    meta: { version?: number; versions?: number[]; currentVersion?: number },
    run: () => Promise<T>,
  ): Promise<T> {
    const { auditor, info, userRef } = this.options;
    const event = await auditor.createEvent({
      eventId,
      severityLevel: 'medium',
      meta: {
        user: userRef,
        component: info.entityRef,
        engine: info.engine,
        secret: `${info.path}${path}`,
        ...meta,
      },
    });
    let result: T;
    try {
      result = await run();
    } catch (error) {
      await event.fail({ error: error as Error });
      throw error;
    }
    await event.success();
    return result;
  }
}

function stateOf(entry: VaultMetadata['versions'][string]): VersionState {
  if (entry.destroyed) return 'destroyed';
  // The time is in the future if versions are set to expire.
  const isDeleted =
    entry.deletion_time !== '' && Date.parse(entry.deletion_time) <= Date.now();
  return isDeleted ? 'deleted' : 'available';
}

function noValue(path: string, version: number) {
  return new NotFoundError(
    `Version ${version} of '${path}' is deleted or does not exist`,
  );
}

function assertData(data: SecretData) {
  const problem = validateData(data);
  if (problem) throw new InputError(problem);
}

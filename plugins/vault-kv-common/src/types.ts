// Secrets and folders are always relative to the folder of the Component.
// Folders end with a slash. The Component's own folder is the empty string.

export type VaultInfo = {
  entityRef: string;
  /** The path of the KV version 2 secret engine, without slashes around it. */
  engine: string;
  /** The Component's folder in the engine, with a trailing slash. */
  path: string;
  /** What the signed-in user may do. */
  can: {
    reveal: boolean;
    create: boolean;
    update: boolean;
    delete: boolean;
    destroy: boolean;
  };
};

export type SecretList = {
  folders: string[];
  secrets: string[];
};

/** Deleted versions can be brought back, destroyed ones cannot. */
export type VersionState = 'available' | 'deleted' | 'destroyed';

export type SecretVersion = {
  version: number;
  createdTime: string;
  state: VersionState;
};

/** What Vault knows about a secret, without any of its values. */
export type SecretDetails = {
  path: string;
  /** Needed to change the secret. 0 if there is no version yet. */
  currentVersion: number;
  /** The versions that Vault has kept, newest first. */
  versions: SecretVersion[];
  customMetadata: Record<string, string>;
};

export type SecretFields = { fields: string[] };

export type SecretData = Record<string, unknown>;

export type SecretValue = {
  path: string;
  version: number;
  data: SecretData;
};

/** A Component of a System that has a folder in Vault. */
export type VaultComponent = {
  entityRef: string;
  title: string;
  /** Missing if the user cannot use the folder. */
  info?: VaultInfo;
  /** Why the folder cannot be used. */
  problem?: string;
};

/**
 * A change that is drafted in a software template, and written when it runs.
 * It is stored with the task, so it has no values. Those are in a
 * `SecretChangeValues`.
 */
export type SecretChange = {
  /** Entity ref of the Component. */
  component: string;
  path: string;
  action: 'create' | 'update';
  /** The version that the user has changed. Only for updates. */
  currentVersion?: number;
  /** Names of the fields that are added, changed or removed. */
  fields: string[];
};

/** The new values of a `SecretChange`, with all fields of the secret. */
export type SecretChangeValues = {
  component: string;
  path: string;
  data: SecretData;
};

/**
 * Name of the scaffolder secret with the JSON of all `SecretChangeValues`.
 * Scaffolder secrets are not shown in the task or its log.
 */
export const VAULT_CHANGES_SECRET = 'vaultChanges';

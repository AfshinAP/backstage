// Keys and folders are always relative to the folder of the Component.
// Folders end with a slash. The Component's own folder is the empty string.

export type KvInfo = {
  entityRef: string;
  /** The Component's folder in Consul, with a trailing slash. */
  prefix: string;
  /** What the signed-in user may do. */
  can: { create: boolean; update: boolean; delete: boolean };
};

export type KvList = {
  folders: string[];
  keys: string[];
  /** True when the ACLs of the Consul token hide some of the keys. */
  incomplete: boolean;
};

export type KvValue = {
  key: string;
  /** Undefined when the value is not text, and so cannot be edited. */
  value?: string;
  /** Changes with every write. Needed to change or delete the key. */
  modifyIndex: number;
};

/** A Component of a System that has a folder in Consul. */
export type KvComponent = {
  entityRef: string;
  title: string;
  /** Missing if the user cannot use the folder. */
  info?: KvInfo;
  /** Why the folder cannot be used. */
  problem?: string;
};

/** A change that is drafted in a software template, and written when it runs. */
export type KvChange = {
  /** Entity ref of the Component. */
  component: string;
  key: string;
  action: 'create' | 'update';
  /** The version that the user has changed. Only for updates. */
  modifyIndex?: number;
  value: string;
};

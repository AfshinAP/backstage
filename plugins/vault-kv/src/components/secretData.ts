import {
  isSecretData,
  type SecretData,
  validateData,
} from '@internal/backstage-plugin-vault-kv-common';

export const MASK = '••••••••';

/** One line of the key/value editor. */
export type Row = {
  id: number;
  name: string;
  value: string;
  /** Values that were saved before stay hidden until they are needed. */
  isHidden: boolean;
};

/** The data to save, or what is wrong with the input. */
export type Parsed =
  | { data: SecretData; problem?: undefined }
  | { data?: undefined; problem: string };

export function formatJson(data: SecretData): string {
  return JSON.stringify(data, null, 2);
}

/** Text is shown as it is, and everything else as JSON. */
export function formatValue(value: unknown): string {
  return typeof value === 'string' ? value : JSON.stringify(value);
}

/** Only then can the key/value editor be used without changing any types. */
export function hasOnlyText(data: SecretData): boolean {
  return Object.values(data).every(value => typeof value === 'string');
}

let nextId = 0;
export function newRow(): Row {
  return { id: nextId++, name: '', value: '', isHidden: false };
}

export function toRows(data: SecretData, isHidden: boolean): Row[] {
  const rows = Object.entries(data).map(([name, value]) => ({
    ...newRow(),
    name,
    value: formatValue(value),
    isHidden,
  }));
  return rows.length ? rows : [newRow()];
}

function check(data: SecretData): Parsed {
  const problem = validateData(data);
  return problem ? { problem } : { data };
}

export function parseRows(rows: Row[]): Parsed {
  const used = rows.filter(row => row.name !== '' || row.value !== '');
  const names = used.map(row => row.name);
  const duplicate = names.find((name, i) => names.indexOf(name) !== i);
  if (duplicate) return { problem: `The key '${duplicate}' is used twice` };
  return check(Object.fromEntries(used.map(row => [row.name, row.value])));
}

export function parseJson(text: string): Parsed {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return { problem: 'This is not valid JSON' };
  }
  if (!isSecretData(data)) {
    return { problem: 'The JSON must be an object, such as {"key": "value"}' };
  }
  return check(data);
}

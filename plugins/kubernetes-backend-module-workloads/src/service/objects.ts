import type {
  ObjectType,
  SecretValue,
} from '@internal/backstage-plugin-kubernetes-workloads-common';
import { stringify } from 'yaml';

const LAST_APPLIED = 'kubectl.kubernetes.io/last-applied-configuration';
const MASK = '***';

export const SECRETS: ObjectType = { apiVersion: 'v1', plural: 'secrets' };

export type KubernetesObject = {
  apiVersion?: string;
  kind?: string;
  metadata?: {
    name?: string;
    namespace?: string;
    creationTimestamp?: string;
    annotations?: Record<string, string>;
    managedFields?: unknown;
  };
  data?: Record<string, string>;
  stringData?: Record<string, string>;
};

/** Of any version, so that no version is shown without a mask. */
export const isSecret = ({ apiVersion, plural }: ObjectType) =>
  !apiVersion.includes('/') && plural === SECRETS.plural;

const mask = (values?: Record<string, string>) =>
  values && Object.fromEntries(Object.keys(values).map(key => [key, MASK]));

/** Values of Secrets are always masked. */
export function toYaml(object: KubernetesObject): string {
  const { apiVersion, kind, metadata, ...rest } = object;
  // Only says which tool has set which field, and is often the longest part.
  const { managedFields: _, ...shown } = metadata ?? {};
  if (kind !== 'Secret') {
    return stringify({ apiVersion, kind, metadata: shown, ...rest });
  }
  // kubectl keeps a copy of the whole Secret here, with its values.
  const { [LAST_APPLIED]: __, ...annotations } = shown.annotations ?? {};
  return stringify({
    apiVersion,
    kind,
    metadata: { ...shown, annotations },
    ...rest,
    ...(rest.data && { data: mask(rest.data) }),
    ...(rest.stringData && { stringData: mask(rest.stringData) }),
  });
}

export function toSecretValues(data: Record<string, string>): SecretValue[] {
  return Object.entries(data).map(([key, encoded]) => {
    const bytes = Buffer.from(encoded, 'base64');
    let value: string | undefined;
    try {
      value = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    } catch {
      // Not text, for example a keystore
    }
    return {
      key,
      bytes: bytes.length,
      value: value?.includes('\0') ? undefined : value,
    };
  });
}

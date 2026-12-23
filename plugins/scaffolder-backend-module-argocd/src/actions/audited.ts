import type { AuditorService } from '@backstage/backend-plugin-api';
import type { JsonObject } from '@backstage/types';

/** Runs something and records its outcome in the audit log. */
export async function audited<T>(
  auditor: AuditorService,
  options: { eventId: string; meta: JsonObject; mergeRequestUrl?: string },
  fn: () => Promise<T>,
): Promise<T> {
  const { eventId, meta, mergeRequestUrl } = options;
  const event = await auditor.createEvent({
    eventId,
    severityLevel: 'medium',
    meta: { ...meta, ...(mergeRequestUrl && { mergeRequestUrl }) },
  });
  try {
    const result = await fn();
    await event.success();
    return result;
  } catch (cause) {
    const hint = mergeRequestUrl
      ? `\nThe change is already merged. To undo it, revert ${mergeRequestUrl}`
      : '';
    const error = new Error(`${(cause as Error).message}${hint}`, { cause });
    await event.fail({ error });
    throw error;
  }
}

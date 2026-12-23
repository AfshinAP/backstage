import type { IncomingMessage } from 'node:http';
import { pipeline } from 'node:stream/promises';
import type { LoggerService } from '@backstage/backend-plugin-api';
import type { Response } from 'express';

/** Passes a log on as it is written, until one of the sides ends it. */
export async function sendLogs(
  res: Response,
  open: (signal: AbortSignal) => Promise<IncomingMessage>,
  options: { maxDurationMs: number; logger: LoggerService },
): Promise<void> {
  const controller = new AbortController();
  // Also if the browser leaves while the log is being opened
  res.on('close', () => controller.abort());
  let logs: IncomingMessage;
  try {
    logs = await open(controller.signal);
  } catch (error) {
    if (controller.signal.aborted) return;
    throw error;
  }

  // Compression would hold lines back until there are enough of them.
  res.setHeader('Cache-Control', 'no-store, no-transform');
  res.setHeader('Content-Type', 'text/plain; charset=utf-8');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  // Keeps nginx from collecting lines.
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders();
  const timer = setTimeout(() => {
    logs.unpipe(res);
    res.end();
  }, options.maxDurationMs);
  try {
    await pipeline(logs, res);
  } catch (error) {
    // The headers are sent, so all that is left is to end the connection.
    options.logger.debug(`A log has ended early: ${error}`);
    res.destroy();
  } finally {
    clearTimeout(timer);
  }
}

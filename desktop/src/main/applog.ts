import { appendFileSync, mkdirSync, renameSync, statSync } from 'node:fs';
import { dirname } from 'node:path';

/**
 * Ava's own diary (~/Library/Logs/Ava/app.log): when it opened, why it quit, and when Ava Brain stopped or came back.
 * Without it an Ava that is gone in the morning says nothing about why. One line per event, no words he typed, no keys.
 */

const MAX_BYTES = 2_000_000;

export function appLog(path: string, now: () => number = Date.now) {
  let ready = false;
  return (event: string, details: Record<string, string | number | boolean | null | undefined> = {}) => {
    try {
      if (!ready) {
        mkdirSync(dirname(path), { recursive: true });
        ready = true;
      }
      // Kept small: the last 2 MB, and the one before it
      if ((statSync(path, { throwIfNoEntry: false })?.size ?? 0) > MAX_BYTES) renameSync(path, `${path}.1`);
      appendFileSync(path, `${JSON.stringify({ t: new Date(now()).toISOString(), event, ...details })}\n`, {
        mode: 0o600,
      });
    } catch {
      // A diary that cannot be written never stops Ava
    }
  };
}

export type AppLog = ReturnType<typeof appLog>;

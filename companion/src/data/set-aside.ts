import { existsSync, renameSync } from 'node:fs';

/**
 * A file of his that is there but could not be read (not JSON, cut short) is renamed to `<file>.unreadable-<time>`
 * before the caller starts empty, so its next save cannot write over what he had (docs/settings.md). A file that is
 * not there yet, or cannot be read just now, is left alone. Never throws.
 */
export function setAsideUnreadable(file: string, error: unknown, now: () => number = Date.now): void {
  // Only a file that is there and is not JSON: a missing file, or one that cannot be read just now (busy, too many open
  // files, permissions), is left exactly where it is
  if (!(error instanceof SyntaxError)) return;
  try {
    if (existsSync(file)) renameSync(file, `${file}.unreadable-${now()}`);
  } catch {
    // Left where it is: still not written over unless the caller saves
  }
}

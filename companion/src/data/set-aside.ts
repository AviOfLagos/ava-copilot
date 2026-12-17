import { existsSync, renameSync } from 'node:fs';

/**
 * A file of his that is there but could not be read (not JSON, cut short) is renamed to `<file>.unreadable-<time>`
 * before the caller starts empty, so its next save cannot write over what he had (docs/settings.md). A file that is
 * simply not there yet is left alone. Never throws.
 */
export function setAsideUnreadable(file: string, error: unknown, now: () => number = Date.now): void {
  if ((error as NodeJS.ErrnoException | undefined)?.code === 'ENOENT') return;
  try {
    if (existsSync(file)) renameSync(file, `${file}.unreadable-${now()}`);
  } catch {
    // Left where it is: still not written over unless the caller saves
  }
}

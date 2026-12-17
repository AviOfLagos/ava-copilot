import { mkdir, readdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { migrateSettings } from '@protocol';
import type { SettingsAdapter, SettingsMarker, SettingsMigration, SettingsMigrationReport } from '@protocol';
import { readDurable, writeDurable } from './durable';

/**
 * The app's settings migrations for its own files (docs/settings.md), run before anything reads them. Which ones have
 * run is kept in `settings-ledger.json`; a copy of what a run touches goes to `settings-backups/` first. A file that
 * is there but cannot be read stops the run, so it is never written over.
 */

export const LEDGER_FILE = 'settings-ledger.json';
const BACKUP_DIR = 'settings-backups';
const BACKUPS_KEPT = 20;

export function desktopFilesAdapter(folder: string, now: () => number = Date.now): SettingsAdapter {
  const path = (key: string) => join(folder, key);
  return {
    store: 'desktop.files',
    read: async key => {
      const read = await readDurable(path(key), now);
      if (read.state === 'read' || read.state === 'missing') return read.value;
      throw new Error(`${key} could not be read`);
    },
    write: (key, value) => writeDurable(path(key), value),
    remove: key => rm(path(key), { force: true }),
    readMarker: async () => {
      const read = await readDurable(path(LEDGER_FILE), now);
      if (read.state === 'unavailable') throw new Error(`${LEDGER_FILE} could not be read`);
      return (read.value as Record<string, SettingsMarker> | undefined)?.['desktop.files'];
    },
    writeMarker: async marker => {
      const read = await readDurable(path(LEDGER_FILE), now);
      if (read.state === 'unavailable') throw new Error(`${LEDGER_FILE} could not be read`);
      const all = read.value && typeof read.value === 'object' ? read.value : {};
      await writeDurable(path(LEDGER_FILE), { ...all, 'desktop.files': marker });
    },
    backup: async copy => {
      const dir = path(BACKUP_DIR);
      await mkdir(dir, { recursive: true, mode: 0o700 });
      await writeFile(join(dir, `${now()}-desktop.files.json`), JSON.stringify(copy), { mode: 0o600 });
      const all = (await readdir(dir)).filter(name => name.endsWith('.json')).sort();
      for (const old of all.slice(0, Math.max(0, all.length - BACKUPS_KEPT))) await rm(join(dir, old), { force: true });
    },
  };
}

/** Never throws: a failed run leaves the files as they were, and the next start tries again. */
export async function runDesktopSettingsMigrations(
  folder: string,
  options: { migrations?: readonly SettingsMigration[]; now?: () => number } = {},
): Promise<SettingsMigrationReport | null> {
  try {
    return await migrateSettings(desktopFilesAdapter(folder, options.now), options);
  } catch {
    return null;
  }
}

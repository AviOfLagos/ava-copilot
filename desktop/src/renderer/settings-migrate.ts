import { migrateSettings } from '@protocol';
import type { SettingsAdapter, SettingsMarker, SettingsMigration, SettingsMigrationReport } from '@protocol';

/**
 * The window's settings migrations (docs/settings.md): its localStorage keys, brought to this build's ledger before
 * the window draws (main.tsx). Values are stored as text; a copy of the touched ones is kept under BACKUP_KEY.
 */

export const LEDGER_KEY = 'ava.settings-ledger';
export const BACKUP_KEY = 'ava.settings-ledger-backup';

export function windowSettingsAdapter(storage: Storage, now: () => number = Date.now): SettingsAdapter {
  const raw = (key: string) => {
    const text = storage.getItem(key);
    return text === null ? undefined : text;
  };
  return {
    store: 'desktop.window',
    read: raw,
    write: (key, value) => storage.setItem(key, typeof value === 'string' ? value : JSON.stringify(value)),
    remove: key => storage.removeItem(key),
    readMarker: () => {
      const text = raw(LEDGER_KEY);
      return text === undefined ? undefined : (JSON.parse(text) as SettingsMarker);
    },
    writeMarker: marker => storage.setItem(LEDGER_KEY, JSON.stringify(marker)),
    backup: copy => {
      const kept = JSON.parse(storage.getItem(BACKUP_KEY) ?? '[]') as unknown[];
      storage.setItem(BACKUP_KEY, JSON.stringify([...kept, { at: now(), copy }].slice(-3)));
    },
  };
}

/** Never throws: a failed run leaves the keys as they were. */
export async function runWindowSettingsMigrations(
  storage: Storage = localStorage,
  options: { migrations?: readonly SettingsMigration[]; now?: () => number } = {},
): Promise<SettingsMigrationReport | null> {
  try {
    return await migrateSettings(windowSettingsAdapter(storage, options.now), options);
  } catch {
    return null;
  }
}

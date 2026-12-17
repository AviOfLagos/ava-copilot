import { migrateSettings, SETTINGS_MARKER_KEY } from '../../../shared/lib/protocol/settings-ledger';
import type {
  SettingsAdapter,
  SettingsMarker,
  SettingsMigration,
  SettingsMigrationReport,
} from '../../../shared/lib/protocol/settings-ledger';

/**
 * The extension's settings migrations (docs/settings.md), run once in the background before anything there reads
 * chrome.storage: `createStorage` reads wait for it (base.ts). Pages open later than the background, so they see the
 * migrated values. A copy of what a run touches is kept under SETTINGS_BACKUP_KEY (the last three runs).
 */

export const SETTINGS_BACKUP_KEY = 'settings-ledger-backup';
const BACKUPS_KEPT = 3;

type Area = Pick<chrome.storage.StorageArea, 'get' | 'set' | 'remove'>;

export function chromeSettingsAdapter(area: Area, now: () => number = Date.now): SettingsAdapter {
  const read = async (key: string) => ((await area.get(key)) as Record<string, unknown>)[key];
  return {
    store: 'extension.local',
    read,
    write: (key, value) => area.set({ [key]: value }),
    remove: key => area.remove(key),
    readMarker: async () => (await read(SETTINGS_MARKER_KEY)) as SettingsMarker | undefined,
    writeMarker: marker => area.set({ [SETTINGS_MARKER_KEY]: marker }),
    backup: async copy => {
      const kept = ((await read(SETTINGS_BACKUP_KEY)) as { at: number; copy: Record<string, unknown> }[]) ?? [];
      await area.set({ [SETTINGS_BACKUP_KEY]: [...kept, { at: now(), copy }].slice(-BACKUPS_KEPT) });
    },
  };
}

let running: Promise<SettingsMigrationReport | null> | null = null;

/** Runs the migrations once per worker; later calls get the same run. Never throws: a failure leaves things as they were. */
export function runSettingsMigrations(
  area: Area,
  migrations?: readonly SettingsMigration[],
): Promise<SettingsMigrationReport | null> {
  running ??= migrateSettings(chromeSettingsAdapter(area), { migrations })
    .then(report => {
      if (report.failed) console.warn(`Settings migration ${report.failed.id} failed; nothing was changed.`);
      return report;
    })
    .catch(() => null);
  return running;
}

import { mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import type { DatabaseSync } from 'node:sqlite';
import { dirname, join } from 'node:path';
import { migrateSettings, SETTINGS_MARKER_KEY } from '@protocol';
import type {
  SettingsAdapter,
  SettingsMarker,
  SettingsMigration,
  SettingsMigrationReport,
  SettingsStoreName,
} from '@protocol';
import type { Logger } from '../log';

/**
 * Ava Brain's settings migrations (docs/settings.md): the `settings` table, the shared records and the JSON files in
 * its data folder, brought to this build's ledger before any route or store reads them. Before a run changes anything
 * a copy of what it touches is written to `<data>/settings-backups/`; a failed step puts every touched key back.
 * Values are never logged, only migration ids.
 */

export const SETTINGS_BACKUP_DIR = 'settings-backups';
const BACKUPS_KEPT = 20;
const markerKey = (store: SettingsStoreName) => `${SETTINGS_MARKER_KEY}:${store}`;

function markers(db: DatabaseSync, store: SettingsStoreName) {
  return {
    readMarker: (): SettingsMarker | undefined => {
      const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(markerKey(store)) as
        { value: string } | undefined;
      return row ? (JSON.parse(row.value) as SettingsMarker) : undefined;
    },
    writeMarker: (marker: SettingsMarker) => {
      db.prepare(
        'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
      ).run(markerKey(store), JSON.stringify(marker));
    },
  };
}

function backupTo(dataDir: string, store: SettingsStoreName, now: () => number) {
  return (copy: Record<string, unknown>) => {
    const dir = join(dataDir, SETTINGS_BACKUP_DIR);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    writeFileSync(join(dir, `${now()}-${store}.json`), JSON.stringify(copy), { mode: 0o600 });
    const all = readdirSync(dir)
      .filter(name => name.endsWith('.json'))
      .sort();
    for (const old of all.slice(0, Math.max(0, all.length - BACKUPS_KEPT))) rmSync(join(dir, old), { force: true });
  };
}

export function brainSettingsAdapter(db: DatabaseSync, dataDir: string, now: () => number): SettingsAdapter {
  return {
    store: 'brain.settings',
    read: key => {
      const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key) as { value: string } | undefined;
      return row?.value;
    },
    write: (key, value) => {
      db.prepare(
        'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
      ).run(key, typeof value === 'string' ? value : JSON.stringify(value));
    },
    remove: key => void db.prepare('DELETE FROM settings WHERE key = ?').run(key),
    ...markers(db, 'brain.settings'),
    backup: backupTo(dataDir, 'brain.settings', now),
  };
}

/** The shared records; a write gets the next `seq` and the time now, so the extension takes the migrated record. */
export function brainRecordsAdapter(db: DatabaseSync, dataDir: string, now: () => number): SettingsAdapter {
  return {
    store: 'brain.records',
    read: key => {
      const row = db.prepare('SELECT value FROM settings_records WHERE name = ?').get(key) as
        { value: string } | undefined;
      return row ? (JSON.parse(row.value) as unknown) : undefined;
    },
    write: (key, value) => {
      const { seq } = db.prepare('SELECT MAX(seq) AS seq FROM settings_records').get() as { seq: number | null };
      db.prepare(
        `INSERT INTO settings_records (name, value, updated_at, seq) VALUES (?, ?, ?, ?)
         ON CONFLICT (name) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at, seq = excluded.seq`,
      ).run(key, JSON.stringify(value), now(), Number(seq ?? 0) + 1);
    },
    remove: key => void db.prepare('DELETE FROM settings_records WHERE name = ?').run(key),
    ...markers(db, 'brain.records'),
    backup: backupTo(dataDir, 'brain.records', now),
  };
}

/** JSON files in the data folder, by their path in it. A file that is there but unreadable stops the run. */
export function brainFilesAdapter(db: DatabaseSync, dataDir: string, now: () => number): SettingsAdapter {
  const path = (key: string) => join(dataDir, key);
  return {
    store: 'brain.files',
    read: key => {
      let text: string;
      try {
        text = readFileSync(path(key), 'utf8');
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
        throw error;
      }
      return JSON.parse(text) as unknown;
    },
    write: (key, value) => {
      mkdirSync(dirname(path(key)), { recursive: true, mode: 0o700 });
      const temporary = `${path(key)}.${process.pid}-${now()}.tmp`;
      writeFileSync(temporary, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
      renameSync(temporary, path(key));
    },
    remove: key => rmSync(path(key), { force: true }),
    ...markers(db, 'brain.files'),
    backup: backupTo(dataDir, 'brain.files', now),
  };
}

/** Every Ava Brain store, in order. Never throws: a store whose run fails is left as it was and logged. */
export async function runBrainSettingsMigrations(args: {
  db: DatabaseSync;
  dataDir: string;
  log: Logger;
  now: () => number;
  migrations?: readonly SettingsMigration[];
}): Promise<SettingsMigrationReport[]> {
  const reports: SettingsMigrationReport[] = [];
  for (const make of [brainSettingsAdapter, brainRecordsAdapter, brainFilesAdapter]) {
    const adapter = make(args.db, args.dataDir, args.now);
    try {
      const report = await migrateSettings(adapter, { migrations: args.migrations, now: args.now });
      reports.push(report);
      if (report.ran.length) args.log.info('Settings migrated', { store: report.store, ran: report.ran.join(',') });
      if (report.failed) {
        args.log.warn('A settings migration failed; nothing was changed', {
          store: report.store,
          migration: report.failed.id,
        });
      }
    } catch (error) {
      args.log.warn('Settings migrations could not run; nothing was changed', {
        store: adapter.store,
        error: error instanceof Error ? error.name : 'unknown',
      });
    }
  }
  return reports;
}

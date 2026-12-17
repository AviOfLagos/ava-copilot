import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { SettingsMigration } from '@protocol';
import { AvaStore } from '../assistant/store';
import { createLogger } from '../log';
import { SETTINGS_BACKUP_DIR, runBrainSettingsMigrations } from '../settings/migrate';
import { SettingsStore } from '../settings/store';

const log = createLogger({}, { write: () => {} });
const HISTORY = resolve(__dirname, '../../../src/shared/lib/protocol/__tests__/fixtures/settings-history');
const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function brain() {
  const dataDir = mkdtempSync(join(tmpdir(), 'ava-settings-'));
  dirs.push(dataDir);
  const store = new AvaStore(dataDir);
  new SettingsStore(store.database);
  return { dataDir, db: store.database };
}

const put = (db: ReturnType<typeof brain>['db'], key: string, value: string) =>
  db.prepare('INSERT INTO settings (key, value) VALUES (?, ?)').run(key, value);
const record = (db: ReturnType<typeof brain>['db'], name: string, value: unknown, seq: number) =>
  db
    .prepare('INSERT INTO settings_records (name, value, updated_at, seq) VALUES (?, ?, ?, ?)')
    .run(name, JSON.stringify(value), 100, seq);

describe('Ava Brain settings migrations', () => {
  it('keeps every value of each older build through this build (fixtures with made-up values)', async () => {
    for (const name of readdirSync(HISTORY).filter(file => file.endsWith('.json'))) {
      const history = JSON.parse(readFileSync(join(HISTORY, name), 'utf8')) as Record<
        string,
        Record<string, unknown> | undefined
      >;
      const { db, dataDir } = brain();
      let seq = 0;
      for (const [key, value] of Object.entries(history['brain.settings'] ?? {})) put(db, key, String(value));
      for (const [key, value] of Object.entries(history['brain.records'] ?? {})) record(db, key, value, ++seq);
      for (const [key, value] of Object.entries(history['brain.files'] ?? {}))
        writeFileSync(join(dataDir, key), JSON.stringify(value));

      const reports = await runBrainSettingsMigrations({ db, dataDir, log, now: () => 1 });
      expect(
        reports.every(report => !report.failed),
        name,
      ).toBe(true);

      for (const [key, value] of Object.entries(history['brain.settings'] ?? {})) {
        const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key) as { value: string };
        expect(row.value, `${name} settings ${key}`).toBe(String(value));
      }
      for (const [key, value] of Object.entries(history['brain.records'] ?? {})) {
        const row = db.prepare('SELECT value FROM settings_records WHERE name = ?').get(key) as { value: string };
        expect(JSON.parse(row.value), `${name} record ${key}`).toEqual(value);
      }
      for (const [key, value] of Object.entries(history['brain.files'] ?? {})) {
        expect(JSON.parse(readFileSync(join(dataDir, key), 'utf8')), `${name} file ${key}`).toEqual(value);
      }
    }
  });

  it('moves a renamed record, keeps a backup, and tells the extension (next seq)', async () => {
    const { db, dataDir } = brain();
    record(db, 'general-settings', { maxSteps: 40, later: 'x' }, 7);
    const migrations: SettingsMigration[] = [
      {
        id: '2-general',
        version: 2,
        store: 'brain.records',
        from: 'general-settings',
        to: 'appearance-settings',
        why: 'test',
      },
    ];
    const reports = await runBrainSettingsMigrations({ db, dataDir, log, now: () => 5, migrations });
    expect(reports.find(r => r.store === 'brain.records')?.ran).toEqual(['2-general']);
    const moved = db.prepare('SELECT value, seq FROM settings_records WHERE name = ?').get('appearance-settings') as {
      value: string;
      seq: number;
    };
    expect(JSON.parse(moved.value)).toEqual({ maxSteps: 40, later: 'x' });
    expect(moved.seq).toBe(8);
    expect(db.prepare('SELECT COUNT(*) AS n FROM settings_records WHERE name = ?').get('general-settings')).toEqual({
      n: 1,
    });
    const backups = readdirSync(join(dataDir, SETTINGS_BACKUP_DIR));
    expect(backups).toEqual(['5-brain.records.json']);
  });

  it('never writes over a file it cannot read', async () => {
    const { db, dataDir } = brain();
    writeFileSync(join(dataDir, 'obsidian.json'), '{not json');
    const migrations: SettingsMigration[] = [
      { id: '2-vault', version: 2, store: 'brain.files', from: 'obsidian.json', to: 'mcp.json', why: 'test' },
    ];
    const reports = await runBrainSettingsMigrations({ db, dataDir, log, now: () => 5, migrations });
    expect(reports.find(r => r.store === 'brain.files')?.failed?.id).toBe('2-vault');
    expect(readFileSync(join(dataDir, 'obsidian.json'), 'utf8')).toBe('{not json');
    // Tried again at the next start
    const marker = db.prepare('SELECT value FROM settings WHERE key = ?').get('settings-ledger:brain.files');
    expect(marker).toBeUndefined();
  });
});

describe('setAsideUnreadable', () => {
  it('moves only a file that is not JSON, never one that could not be read just now', async () => {
    const { setAsideUnreadable } = await import('../data/set-aside');
    const { dataDir } = brain();
    const file = join(dataDir, 'whatsapp-groups.json');
    writeFileSync(file, '{"groups":[]}');
    setAsideUnreadable(file, Object.assign(new Error('busy'), { code: 'EBUSY' }), () => 1);
    setAsideUnreadable(file, new TypeError('shape'), () => 1);
    expect(readFileSync(file, 'utf8')).toBe('{"groups":[]}');
    setAsideUnreadable(file, new SyntaxError('bad'), () => 2);
    expect(readdirSync(dataDir)).toContain('whatsapp-groups.json.unreadable-2');
  });
});

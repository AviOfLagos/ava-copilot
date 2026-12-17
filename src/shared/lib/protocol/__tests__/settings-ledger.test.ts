import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { SETTINGS_RECORDS } from '../companion';
import {
  fillMissing,
  migrateSettings,
  SETTINGS_DYNAMIC,
  SETTINGS_KEYS,
  SETTINGS_LEDGER_VERSION,
  SETTINGS_MIGRATIONS,
  SETTINGS_RETIRED,
  SETTINGS_STORES,
  settingsKeysOf,
} from '../settings-ledger';
import type { SettingsAdapter, SettingsMarker, SettingsMigration, SettingsStoreName } from '../settings-ledger';
import { scanSettings } from './settings-scan';

const REPO = resolve(__dirname, '../../../../..');
const LOCK = JSON.parse(readFileSync(resolve(__dirname, '../settings-ledger.lock.json'), 'utf8')) as {
  version: number;
  keys: Record<SettingsStoreName, string[]>;
};
const HISTORY = resolve(__dirname, 'fixtures/settings-history');
const FIX = 'Fix: see docs/settings.md (add the key to SETTINGS_KEYS, or declare a migration or a retirement).';

const retired = (store: SettingsStoreName) => SETTINGS_RETIRED.filter(r => r.store === store).map(r => r.key);
const movedAway = (store: SettingsStoreName) =>
  SETTINGS_MIGRATIONS.filter(m => m.store === store && m.from !== m.to).map(m => m.from);

/** A store in memory, as the runner sees one. */
function memory(store: SettingsStoreName, initial: Record<string, unknown>, failOn?: string) {
  const data = new Map(Object.entries(structuredClone(initial)));
  let marker: SettingsMarker | undefined;
  const backups: Record<string, unknown>[] = [];
  const adapter: SettingsAdapter = {
    store,
    read: key => structuredClone(data.get(key)),
    write: (key, value) => {
      if (key === failOn) throw new Error('disk full');
      data.set(key, structuredClone(value));
    },
    remove: key => void data.delete(key),
    readMarker: () => marker,
    writeMarker: next => void (marker = next),
    backup: copy => void backups.push(copy),
  };
  return { adapter, data, backups, marker: () => marker };
}

/** Every leaf of a value, by path. */
function leaves(value: unknown, path = ''): [string, unknown][] {
  if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
    return Object.entries(value).flatMap(([key, inner]) => leaves(inner, `${path}.${key}`));
  }
  return [[path, value]];
}
const at = (value: unknown, path: string) =>
  path
    .split('.')
    .slice(1)
    .reduce<unknown>((inner, key) => (inner as Record<string, unknown> | undefined)?.[key], value);

describe('settings ledger: every key the code uses is declared', () => {
  const { found, unresolved } = scanSettings(REPO);

  it('scans every store', () => {
    for (const store of SETTINGS_STORES.filter(s => s !== 'brain.records')) {
      expect(
        found.some(f => f.store === store),
        store,
      ).toBe(true);
    }
  });

  it('knows every key the code names', () => {
    const missing = found.filter(f => !settingsKeysOf(f.store).includes(f.key));
    expect(
      missing.map(f => `${f.store} "${f.key}" (${f.file})`),
      `Keys the code uses that are not in the ledger. ${FIX}`,
    ).toEqual([]);
  });

  it('knows every key built at run time, by its file', () => {
    const dynamic = new Set(SETTINGS_DYNAMIC.map(d => `${d.store} ${d.file}`));
    const strays = unresolved.filter(u => !dynamic.has(`${u.store} ${u.file}`));
    expect(
      strays.map(u => `${u.store} ${u.file}: ${u.expression}`),
      'A key the scanner cannot read: name it with a constant, or list the file in SETTINGS_DYNAMIC.',
    ).toEqual([]);
  });

  it('has the shared records exactly as SETTINGS_RECORDS lists them', () => {
    expect(settingsKeysOf('brain.records').sort()).toEqual([...SETTINGS_RECORDS].sort());
  });

  it('lists only keys the code still uses (a renamed or removed key needs a migration or a retirement)', () => {
    const used = new Set(found.map(f => `${f.store} ${f.key}`));
    for (const d of SETTINGS_DYNAMIC) for (const key of d.keys ?? []) used.add(`${d.store} ${key}`);
    for (const key of SETTINGS_RECORDS) used.add(`brain.records ${key}`);
    const stale = SETTINGS_KEYS.filter(entry => !used.has(`${entry.store} ${entry.key}`));
    expect(
      stale.map(entry => `${entry.store} "${entry.key}"`),
      `No code reads these any more. If one was renamed, add a migration from it; if it was dropped, move it to SETTINGS_RETIRED. ${FIX}`,
    ).toEqual([]);
  });
});

describe('settings ledger: nothing is ever dropped', () => {
  it('still accounts for every key of every earlier version (settings-ledger.lock.json)', () => {
    for (const store of SETTINGS_STORES) {
      const accounted = new Set([...settingsKeysOf(store), ...retired(store), ...movedAway(store)]);
      const lost = (LOCK.keys[store] ?? []).filter(key => !accounted.has(key));
      expect(lost, `${store}: keys an earlier build used, now with no owner, migration or retirement. ${FIX}`).toEqual(
        [],
      );
    }
  });

  it('has every current key in the lock, so the next change is checked against it', () => {
    for (const store of SETTINGS_STORES) {
      const missing = [...settingsKeysOf(store), ...retired(store)].filter(key => !LOCK.keys[store]?.includes(key));
      expect(missing, `${store}: add these to settings-ledger.lock.json (it only grows).`).toEqual([]);
    }
    expect(LOCK.version).toBe(SETTINGS_LEDGER_VERSION);
  });

  it('has each key once per store, an owner and a version for each', () => {
    const seen = new Set<string>();
    for (const entry of SETTINGS_KEYS) {
      const id = `${entry.store} ${entry.key}`;
      expect(seen.has(id), id).toBe(false);
      seen.add(id);
      expect(entry.owner.length > 0 && entry.since >= 1 && entry.since <= SETTINGS_LEDGER_VERSION, id).toBe(true);
    }
  });

  it('has well-formed migrations', () => {
    const ids = SETTINGS_MIGRATIONS.map(m => m.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const m of SETTINGS_MIGRATIONS) {
      expect(m.version <= SETTINGS_LEDGER_VERSION, m.id).toBe(true);
      expect(settingsKeysOf(m.store), `${m.id}: the new key must be in SETTINGS_KEYS`).toContain(m.to);
      expect(m.why.length > 0, m.id).toBe(true);
    }
  });
});

describe('settings history: every value an older build wrote survives into this one', () => {
  const fixtures = readdirSync(HISTORY).filter(name => name.endsWith('.json'));

  it('has fixtures from several older builds', () => {
    expect(fixtures.length).toBeGreaterThanOrEqual(3);
  });

  for (const name of fixtures) {
    const history = JSON.parse(readFileSync(join(HISTORY, name), 'utf8')) as Record<string, unknown>;
    for (const store of SETTINGS_STORES) {
      const saved = history[store] as Record<string, unknown> | undefined;
      if (!saved) continue;
      it(`${name} ${store}`, async () => {
        // Known to this build: each key is in the lock (current, migrated or retired)
        const unknown = Object.keys(saved).filter(key => !LOCK.keys[store].includes(key));
        expect(unknown, 'a key an older build wrote that the ledger never had').toEqual([]);

        const { adapter, data } = memory(store, saved);
        const report = await migrateSettings(adapter);
        expect(report.failed).toBeUndefined();
        for (const [key, value] of Object.entries(saved)) {
          // Still there under its own name: a migration never removes the old key
          expect(data.get(key), `${key} kept`).toEqual(value);
          // And carried to every key it was moved to, each field it had unchanged unless the new key had its own
          for (const m of SETTINGS_MIGRATIONS.filter(m => m.store === store && m.from === key && m.from !== m.to)) {
            const moved = data.get(m.to);
            expect(moved, `${key} → ${m.to}`).toBeDefined();
            if (!m.transform && !(m.to in saved)) {
              for (const [path, leaf] of leaves(value)) expect(at(moved, path), `${m.to}${path}`).toEqual(leaf);
            }
          }
        }
      });
    }
  }
});

describe('migrateSettings', () => {
  const rename: SettingsMigration = {
    id: '2-rename',
    version: 2,
    store: 'desktop.files',
    from: 'old.json',
    to: 'new.json',
    why: 'test',
  };

  it('moves a value to its new key, keeps the old one, and records it once', async () => {
    const store = memory('desktop.files', { 'old.json': { theme: 'dark', extra: { a: 1 } } });
    const report = await migrateSettings(store.adapter, { migrations: [rename], version: 2, now: () => 5 });
    expect(report.ran).toEqual(['2-rename']);
    expect(store.data.get('new.json')).toEqual({ theme: 'dark', extra: { a: 1 } });
    expect(store.data.get('old.json')).toEqual({ theme: 'dark', extra: { a: 1 } });
    expect(store.marker()).toEqual({ version: 2, applied: ['2-rename'], at: 5 });
    expect(store.backups).toEqual([{ 'old.json': { theme: 'dark', extra: { a: 1 } }, 'new.json': undefined }]);
    // A second start does nothing
    const again = await migrateSettings(store.adapter, { migrations: [rename], version: 2 });
    expect(again.ran).toEqual([]);
  });

  it('never replaces what the new key already holds; only fills what it lacks', async () => {
    const store = memory('desktop.files', {
      'old.json': { theme: 'dark', size: 2 },
      'new.json': { theme: 'light' },
    });
    await migrateSettings(store.adapter, { migrations: [rename], version: 2 });
    expect(store.data.get('new.json')).toEqual({ theme: 'light', size: 2 });
  });

  it('skips a migration whose old key is not there', async () => {
    const store = memory('desktop.files', {});
    const report = await migrateSettings(store.adapter, { migrations: [rename], version: 2 });
    expect(report.skipped).toEqual(['2-rename']);
    expect(store.data.size).toBe(0);
    expect(store.marker()?.applied).toEqual(['2-rename']);
  });

  it('puts everything back and leaves the marker when a step fails', async () => {
    const second: SettingsMigration = { ...rename, id: '2-second', from: 'a.json', to: 'b.json' };
    const store = memory('desktop.files', { 'old.json': { x: 1 }, 'a.json': { y: 2 } }, 'b.json');
    const report = await migrateSettings(store.adapter, { migrations: [rename, second], version: 2 });
    expect(report.failed).toEqual({ id: '2-second', message: 'disk full' });
    expect(store.data.has('new.json')).toBe(false);
    expect(store.data.get('old.json')).toEqual({ x: 1 });
    expect(store.marker()).toBeUndefined();
  });

  it('keeps unknown fields through a change of shape in place', async () => {
    const reshape: SettingsMigration = {
      id: '2-reshape',
      version: 2,
      store: 'extension.local',
      from: 'general-settings',
      to: 'general-settings',
      why: 'test',
      transform: value => {
        const { limit, ...rest } = value as { limit?: number };
        return limit === undefined ? value : { ...rest, maxSteps: limit };
      },
    };
    const store = memory('extension.local', { 'general-settings': { limit: 9, unknownLater: 'kept' } });
    await migrateSettings(store.adapter, { migrations: [reshape], version: 2 });
    expect(store.data.get('general-settings')).toEqual({ maxSteps: 9, unknownLater: 'kept', limit: 9 });
  });

  it('only stamps the version when nothing is pending', async () => {
    const store = memory('brain.settings', { model: '{}' });
    await migrateSettings(store.adapter, { migrations: [], version: 3, now: () => 1 });
    expect(store.marker()).toEqual({ version: 3, applied: [], at: 1 });
    expect(store.data.get('model')).toBe('{}');
  });
});

describe('fillMissing', () => {
  it('keeps every saved field and adds only absent ones', () => {
    expect(fillMissing({ a: 1, n: { b: false } }, { a: 2, c: 3, n: { b: true, d: 4 } })).toEqual({
      a: 1,
      c: 3,
      n: { b: false, d: 4 },
    });
    expect(fillMissing(undefined, { a: 1 })).toEqual({ a: 1 });
    expect(fillMissing('kept', { a: 1 })).toBe('kept');
  });
});

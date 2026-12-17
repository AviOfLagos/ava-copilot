import { chmodSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { SettingsMigration } from '@protocol';
import { AppearanceStore } from '../appearance-store';
import { updateDurable } from '../durable';
import { LEDGER_FILE, runDesktopSettingsMigrations } from '../settings-migrate';
import { BACKUP_KEY, LEDGER_KEY, runWindowSettingsMigrations } from '../../renderer/settings-migrate';

const HISTORY = resolve(import.meta.dirname, '../../../../src/shared/lib/protocol/__tests__/fixtures/settings-history');
const dirs: string[] = [];
const userData = () => {
  const dir = mkdtempSync(join(tmpdir(), 'ava-settings-'));
  dirs.push(dir);
  return dir;
};
afterEach(() => {
  for (const dir of dirs.splice(0)) {
    chmodSync(dir, 0o700);
    rmSync(dir, { recursive: true, force: true });
  }
});

class MemoryStorage implements Storage {
  private data = new Map<string, string>();
  get length() {
    return this.data.size;
  }
  clear() {
    this.data.clear();
  }
  getItem(key: string) {
    return this.data.get(key) ?? null;
  }
  key(index: number) {
    return [...this.data.keys()][index] ?? null;
  }
  removeItem(key: string) {
    this.data.delete(key);
  }
  setItem(key: string, value: string) {
    this.data.set(key, String(value));
  }
}

describe("the app's files through an update", () => {
  it('keeps every file an older build wrote, byte for byte (fixtures with made-up values)', async () => {
    for (const name of readdirSync(HISTORY).filter(file => file.endsWith('.json'))) {
      const files = (JSON.parse(readFileSync(join(HISTORY, name), 'utf8')) as Record<string, unknown>)[
        'desktop.files'
      ] as Record<string, unknown> | undefined;
      if (!files) continue;
      const dir = userData();
      for (const [file, value] of Object.entries(files)) writeFileSync(join(dir, file), JSON.stringify(value));
      const report = await runDesktopSettingsMigrations(dir, { now: () => 1 });
      expect(report?.failed).toBeUndefined();
      for (const [file, value] of Object.entries(files)) {
        expect(JSON.parse(readFileSync(join(dir, file), 'utf8')), `${name} ${file}`).toEqual(value);
      }
      expect(JSON.parse(readFileSync(join(dir, LEDGER_FILE), 'utf8'))['desktop.files'].version).toBeGreaterThan(0);
    }
  });

  it('moves a renamed file and keeps a copy first', async () => {
    const dir = userData();
    writeFileSync(join(dir, 'startup.json'), JSON.stringify({ on: false, later: 1 }));
    const migrations: SettingsMigration[] = [
      { id: '2-startup', version: 2, store: 'desktop.files', from: 'startup.json', to: 'updates.json', why: 'test' },
    ];
    const report = await runDesktopSettingsMigrations(dir, { migrations, now: () => 9 });
    expect(report?.ran).toEqual(['2-startup']);
    expect(JSON.parse(readFileSync(join(dir, 'updates.json'), 'utf8'))).toEqual({ on: false, later: 1 });
    expect(readdirSync(join(dir, 'settings-backups'))).toEqual(['9-desktop.files.json']);
  });

  it('does not write over a file that is not JSON', async () => {
    const dir = userData();
    writeFileSync(join(dir, 'startup.json'), '{broken');
    const migrations: SettingsMigration[] = [
      { id: '2-startup', version: 2, store: 'desktop.files', from: 'startup.json', to: 'updates.json', why: 'test' },
    ];
    const report = await runDesktopSettingsMigrations(dir, { migrations, now: () => 9 });
    expect(report?.failed?.id).toBe('2-startup');
    // readDurable set it aside rather than lose it
    expect(readdirSync(dir).some(name => name.startsWith('startup.json.unreadable-'))).toBe(true);
  });
});

describe('a file there but unreadable is never replaced', () => {
  it('updateDurable refuses instead of writing defaults over it', async () => {
    if (process.getuid?.() === 0) return;
    const dir = userData();
    const file = join(dir, 'startup.json');
    writeFileSync(file, JSON.stringify({ on: false }));
    chmodSync(file, 0o000);
    await expect(updateDurable(file, { on: true, auto: true }, { auto: false })).rejects.toThrow('not changed');
    chmodSync(file, 0o600);
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ on: false });
  });

  it('the look keeps fields a later build added', async () => {
    const dir = userData();
    const file = join(dir, 'appearance.json');
    writeFileSync(file, JSON.stringify({ theme: 'dark', textScale: 110, density: 'cozy', fromLater: { x: 1 } }));
    await new AppearanceStore(file).update({ theme: 'light' });
    expect(JSON.parse(readFileSync(file, 'utf8'))).toMatchObject({ theme: 'light', fromLater: { x: 1 } });
  });
});

describe("the window's storage through an update", () => {
  it('keeps every key and marks the version', async () => {
    const storage = new MemoryStorage();
    storage.setItem('ava.macVoice', 'Samantha');
    storage.setItem('ava-rail-collapsed', '1');
    const report = await runWindowSettingsMigrations(storage, { now: () => 3 });
    expect(report?.ran).toEqual([]);
    expect(storage.getItem('ava.macVoice')).toBe('Samantha');
    expect(storage.getItem('ava-rail-collapsed')).toBe('1');
    expect(JSON.parse(storage.getItem(LEDGER_KEY)!).version).toBeGreaterThan(0);
  });

  it('moves a renamed key, keeps the old one and a copy', async () => {
    const storage = new MemoryStorage();
    storage.setItem('ava.talkEngine', 'local');
    const migrations: SettingsMigration[] = [
      { id: '2-talk', version: 2, store: 'desktop.window', from: 'ava.talkEngine', to: 'ava.macVoice', why: 'test' },
    ];
    await runWindowSettingsMigrations(storage, { migrations, now: () => 3 });
    expect(storage.getItem('ava.macVoice')).toBe('local');
    expect(storage.getItem('ava.talkEngine')).toBe('local');
    expect(JSON.parse(storage.getItem(BACKUP_KEY)!)).toEqual([{ at: 3, copy: { 'ava.talkEngine': 'local' } }]);
  });
});

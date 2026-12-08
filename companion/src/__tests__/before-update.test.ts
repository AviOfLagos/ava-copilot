import { mkdtempSync, readdirSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import { AvaStore } from '../assistant/store';
import { BEFORE_UPDATE_DIR, snapshotBeforeUpdate } from '../backup/before-update';
import { createLogger } from '../log';

const log = createLogger({}, { write: () => {} });
const dirs: string[] = [];
const dataDir = () => {
  const dir = mkdtempSync(join(tmpdir(), 'ava-before-update-'));
  dirs.push(dir);
  return dir;
};
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('ava.db before a new build', () => {
  it('copies his data once per new build, and keeps the last three copies', () => {
    const dir = dataDir();
    expect(snapshotBeforeUpdate({ dataDir: dir, build: 'build-1', log })).toBe('first');
    const store = new AvaStore(dir);
    store.setSetting('model', '{"provider":"ollama"}');
    store.close();

    let at = 1_000;
    const now = () => (at += 1);
    expect(snapshotBeforeUpdate({ dataDir: dir, build: 'build-1', log, now })).toBe('same');
    expect(snapshotBeforeUpdate({ dataDir: dir, build: 'build-2', log, now })).toBe('saved');
    expect(snapshotBeforeUpdate({ dataDir: dir, build: 'build-2', log, now })).toBe('same');

    const copies = readdirSync(join(dir, BEFORE_UPDATE_DIR));
    expect(copies).toHaveLength(1);
    const copy = join(dir, BEFORE_UPDATE_DIR, copies[0]);
    expect(statSync(copy).mode & 0o777).toBe(0o600);
    const read = new DatabaseSync(copy, { readOnly: true });
    expect(read.prepare("SELECT value FROM settings WHERE key = 'model'").get()).toEqual({
      value: '{"provider":"ollama"}',
    });
    read.close();

    for (const build of ['build-3', 'build-4', 'build-5']) snapshotBeforeUpdate({ dataDir: dir, build, log, now });
    expect(readdirSync(join(dir, BEFORE_UPDATE_DIR))).toHaveLength(3);
  });
});

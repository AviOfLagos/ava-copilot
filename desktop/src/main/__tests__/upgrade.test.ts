import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { AppearanceStore } from '../appearance-store';
import { loadDurable, mergeDefaults, readDurable, updateDurable } from '../durable';
import { Startup } from '../startup';
import type { LoginItems } from '../startup';

// An update replaces Ava.app and nothing else: his choices live in Application Support/Ava. These tests play the
// update: build N saves his choices, build N+1 (new defaults, a new key) starts on the same folder, and nothing he set
// may change.

const items: LoginItems = { set: () => undefined, get: () => ({ openAtLogin: true, status: 'enabled' }) };
const dirs: string[] = [];
const userData = () => {
  const dir = mkdtempSync(join(tmpdir(), 'ava-upgrade-'));
  dirs.push(dir);
  return dir;
};
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});
const snapshot = (dir: string) =>
  Object.fromEntries(
    readdirSync(dir)
      .sort()
      .map(name => [name, readFileSync(join(dir, name), 'utf8')]),
  );

describe('mergeDefaults', () => {
  it('fills only what was never set, keeps every saved value and every key it does not know', () => {
    const saved = { auto: false, later: 'from a newer build', nested: { a: 1 } };
    expect(mergeDefaults(saved, { auto: true, fresh: 3, nested: { a: 0, b: 2 } })).toEqual({
      auto: false,
      later: 'from a newer build',
      fresh: 3,
      nested: { a: 1, b: 2 },
    });
  });

  it('keeps a saved false, zero, empty text or null over a default', () => {
    expect(mergeDefaults({ on: false, n: 0, s: '', x: null }, { on: true, n: 5, s: 'd', x: 'd' })).toEqual({
      on: false,
      n: 0,
      s: '',
      x: null,
    });
  });

  it('gives the defaults for nothing saved, without sharing them', () => {
    const defaults = { nested: { a: 1 } };
    const merged = mergeDefaults(undefined, defaults);
    expect(merged).toEqual(defaults);
    merged.nested.a = 2;
    expect(defaults.nested.a).toBe(1);
  });
});

describe('an update keeps his choices', () => {
  it('build N saves them, build N+1 reads every one unchanged and rewrites nothing', async () => {
    const dir = userData();
    // Build N: he turns start-at-login off, picks a look, switches automatic updates off
    await new Startup({ file: join(dir, 'startup.json'), items, packaged: true }).set(false);
    await new AppearanceStore(join(dir, 'appearance.json')).update({ theme: 'light', textScale: 120 });
    await updateDurable(join(dir, 'updates.json'), { auto: true }, { auto: false });
    const before = snapshot(dir);

    // Build N+1 starts on the same folder, with a default of its own added
    expect(await new Startup({ file: join(dir, 'startup.json'), items, packaged: true }).wanted()).toBe(false);
    expect(await new AppearanceStore(join(dir, 'appearance.json')).get()).toMatchObject({
      theme: 'light',
      textScale: 120,
    });
    expect(await loadDurable(join(dir, 'updates.json'), { auto: true, channel: 'stable' })).toEqual({
      auto: false,
      channel: 'stable',
    });
    expect(snapshot(dir)).toEqual(before);

    // His next change in build N+1 keeps what build N+1 does not touch
    await updateDurable(join(dir, 'updates.json'), { auto: true, channel: 'stable' }, { channel: 'beta' });
    expect(JSON.parse(readFileSync(join(dir, 'updates.json'), 'utf8'))).toEqual({ auto: false, channel: 'beta' });
  });

  it('an older build does not drop what a newer one saved', async () => {
    const dir = userData();
    const file = join(dir, 'updates.json');
    writeFileSync(file, JSON.stringify({ auto: true, channel: 'beta' }));
    await updateDurable(file, { auto: true }, { auto: false });
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ auto: false, channel: 'beta' });
  });

  it('sets an unreadable file aside instead of writing over it', async () => {
    const dir = userData();
    const file = join(dir, 'appearance.json');
    writeFileSync(file, '{"theme":"light", cut short');
    const store = new AppearanceStore(file);
    expect((await store.get()).theme).toBe('dark');
    const aside = readdirSync(dir).find(name => name.startsWith('appearance.json.unreadable-'));
    expect(aside).toBeDefined();
    expect(readFileSync(join(dir, aside!), 'utf8')).toBe('{"theme":"light", cut short');
    await store.update({ density: 'roomy' });
    expect(readFileSync(join(dir, aside!), 'utf8')).toBe('{"theme":"light", cut short');
    expect((await readDurable(file)).state).toBe('read');
  });
});

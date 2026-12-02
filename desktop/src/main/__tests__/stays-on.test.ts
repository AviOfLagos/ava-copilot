import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { appLog } from '../applog';
import { Startup } from '../startup';
import type { LoginItems } from '../startup';
import { avaRunning, decide, KEEPALIVE_PLIST } from '../watch';

const program = '/Applications/Ava.app/Contents/MacOS/Ava';

describe('the watcher', () => {
  it('sees Ava itself, not its helpers, Ava Brain or itself', () => {
    const ps = [
      `${program} --ava-watch`,
      `${program} /Applications/Ava.app/Contents/Resources/brain/dist/nex-brain.mjs start`,
      '/Applications/Ava.app/Contents/Frameworks/Ava Helper (Renderer).app/Contents/MacOS/Ava Helper (Renderer) --type=renderer',
    ].join('\n');
    expect(avaRunning(ps, program)).toBe(false);
    expect(avaRunning(`${ps}\n  ${program}`, program)).toBe(true);
    expect(avaRunning(`${program} -psn_0_12345`, program)).toBe(true);
  });

  it('reopens Ava only when it stopped without being quit, and gives up after three times in ten minutes', () => {
    const now = 1_000_000;
    expect(decide({ running: true, marked: true, reopenedAt: [], now })).toBe('nothing');
    // He quit it: the mark went with it
    expect(decide({ running: false, marked: false, reopenedAt: [], now })).toBe('nothing');
    expect(decide({ running: false, marked: true, reopenedAt: [], now })).toBe('reopen');
    expect(decide({ running: false, marked: true, reopenedAt: [now - 1, now - 2, now - 3], now })).toBe('give-up');
    expect(decide({ running: false, marked: true, reopenedAt: [now - 11 * 60_000, now - 2, now - 3], now })).toBe(
      'reopen',
    );
  });
});

describe('Settings › Startup', () => {
  const fake = () => {
    const calls: Array<Record<string, unknown>> = [];
    const items: LoginItems = {
      set: options => void calls.push(options),
      get: options => ({ openAtLogin: true, status: options?.type ? 'requires-approval' : 'enabled' }),
    };
    return { calls, items };
  };

  it('is on by default, for the app and its watcher, and says when macOS waits for his OK', async () => {
    const { calls, items } = fake();
    const startup = new Startup({ file: join(mkdtempSync(join(tmpdir(), 'ava-')), 's.json'), items, packaged: true });
    const view = await startup.apply();
    expect(view).toEqual({ on: true, login: 'enabled', watcher: 'requires-approval' });
    expect(calls).toEqual([
      { openAtLogin: true },
      { type: 'agentService', serviceName: KEEPALIVE_PLIST, openAtLogin: true },
    ]);
  });

  it('keeps his off, and turns both off', async () => {
    const { calls, items } = fake();
    const file = join(mkdtempSync(join(tmpdir(), 'ava-')), 's.json');
    const view = await new Startup({ file, items, packaged: true }).set(false);
    expect(view).toEqual({ on: false, login: 'off', watcher: 'off' });
    expect(calls.every(call => call.openAtLogin === false)).toBe(true);
    expect(await new Startup({ file, items, packaged: true }).wanted()).toBe(false);
  });

  it('has no watcher when run from source', async () => {
    const { calls, items } = fake();
    const view = await new Startup({
      file: join(mkdtempSync(join(tmpdir(), 'ava-')), 's.json'),
      items,
      packaged: false,
    }).apply();
    expect(view.watcher).toBeNull();
    expect(calls).toEqual([{ openAtLogin: true }]);
  });
});

describe('Ava’s diary', () => {
  it('writes one line per event', () => {
    const path = join(mkdtempSync(join(tmpdir(), 'ava-')), 'Logs', 'app.log');
    const log = appLog(path, () => 0);
    log('opened', { atLogin: true });
    log('quit');
    expect(
      readFileSync(path, 'utf8')
        .trim()
        .split('\n')
        .map(line => JSON.parse(line)),
    ).toEqual([
      { t: '1970-01-01T00:00:00.000Z', event: 'opened', atLogin: true },
      { t: '1970-01-01T00:00:00.000Z', event: 'quit' },
    ]);
  });
});

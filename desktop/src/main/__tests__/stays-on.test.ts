import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { appLog } from '../applog';
import { Startup } from '../startup';
import type { LoginItems } from '../startup';
import {
  buildStamp,
  IDLE_RESTART_SECONDS,
  newBuildInstalled,
  REPAIR_EVERY_MS,
  restartNow,
  shouldRepairWatcher,
  watcherHealth,
} from '../keep-running';
import { decide, GRACE_MS, isAva, KEEPALIVE_PLIST, readMark, writeMarkText } from '../watch';
import type { MarkState } from '../watch';

const program = '/Applications/Ava.app/Contents/MacOS/Ava';

describe('the watcher', () => {
  it('reads the mark Ava wrote, and counts a missing or garbled one as a quit long ago', () => {
    expect(readMark(null)).toEqual({ state: 'quit', pid: null, at: 0 });
    expect(readMark('garbled')).toEqual({ state: 'quit', pid: null, at: 0 });
    // A mark from before states existed is a running Ava
    expect(readMark('{"pid":4242,"at":1}')).toEqual({ state: 'running', pid: 4242, at: 1 });
    expect(readMark(writeMarkText('off', null, 5))).toEqual({ state: 'off', pid: null, at: 5 });
    expect(readMark('{"pid":1,"state":"nonsense","at":2}')).toEqual({ state: 'running', pid: null, at: 2 });
  });

  it('trusts the pid’s executable, not anyone’s arguments', () => {
    expect(isAva(`${program}\n`, program)).toBe(true);
    expect(isAva('/usr/bin/some-other-tool', program)).toBe(false);
    expect(isAva(null, program)).toBe(false);
  });

  it('brings Ava back after any exit but "Turn Ava off", and gives up after three times in ten minutes', () => {
    const now = 10_000_000;
    const mark = (state: MarkState, ago = 60 * 60_000) => ({ state, pid: null, at: now - ago });
    expect(decide({ running: true, mark: mark('running'), reopenedAt: [], now })).toBe('nothing');
    // Crashed or killed: at once
    expect(decide({ running: false, mark: mark('running', 0), reopenedAt: [], now })).toBe('reopen');
    // Quit from the menu to pick up a build: it comes back (it used to stay closed)
    expect(decide({ running: false, mark: mark('quit'), reopenedAt: [], now })).toBe('reopen');
    // ...after a short wait, so a quit on the way to a logout or a restart is not fought
    expect(decide({ running: false, mark: mark('quit', 1000), reopenedAt: [], now })).toBe('wait');
    expect(decide({ running: false, mark: mark('restart', 30_000), reopenedAt: [], now })).toBe('wait');
    expect(decide({ running: false, mark: mark('restart', GRACE_MS.restart), reopenedAt: [], now })).toBe('reopen');
    expect(decide({ running: false, mark: mark('shutdown', 60_000), reopenedAt: [], now })).toBe('wait');
    // His clear choice is kept, however long ago
    expect(decide({ running: false, mark: mark('off'), reopenedAt: [], now })).toBe('nothing');
    expect(decide({ running: false, mark: mark('quit'), reopenedAt: [now - 1, now - 2, now - 3], now })).toBe(
      'give-up',
    );
    expect(decide({ running: false, mark: mark('quit'), reopenedAt: [now - 11 * 60_000, now - 2, now - 3], now })).toBe(
      'reopen',
    );
  });
});

describe('keeping Ava on', () => {
  it('notices a new Ava.app installed while this one runs', () => {
    const before = buildStamp({ ino: 10, mtimeMs: 1000.4 });
    expect(before).toBe('10:1000');
    expect(newBuildInstalled(before, buildStamp({ ino: 10, mtimeMs: 1000 }))).toBe(false);
    expect(newBuildInstalled(before, buildStamp({ ino: 11, mtimeMs: 2000 }))).toBe(true);
    // Mid-copy (nothing there yet) or run from source is not a new build
    expect(newBuildInstalled(before, null)).toBe(false);
    expect(newBuildInstalled(null, '1:1')).toBe(false);
  });

  it('restarts by itself only when he is away and Ava Brain has nothing in hand', () => {
    const idle = IDLE_RESTART_SECONDS;
    expect(restartNow({ newBuild: true, busy: false, idleSeconds: idle })).toBe(true);
    expect(restartNow({ newBuild: true, busy: false, idleSeconds: idle - 1 })).toBe(false);
    expect(restartNow({ newBuild: true, busy: true, idleSeconds: idle * 10 })).toBe(false);
    expect(restartNow({ newBuild: false, busy: false, idleSeconds: idle * 10 })).toBe(false);
  });

  it('tells a running watcher from a quiet one, and registers a quiet one again at most every half hour', () => {
    const now = 5_000_000;
    const beat = (at: number) => JSON.stringify({ pid: 9, at });
    expect(watcherHealth(beat(now - 20_000), now, true)).toEqual({ state: 'running', seenAt: now - 20_000 });
    expect(watcherHealth(beat(now - 5 * 60_000), now, true).state).toBe('not-running');
    expect(watcherHealth(null, now, true)).toEqual({ state: 'not-running', seenAt: null });
    expect(watcherHealth('garbled', now, true).state).toBe('not-running');
    // Switched off, or run from source: there is no watcher to miss
    expect(watcherHealth(null, now, false).state).toBe('none');
    const quiet = watcherHealth(null, now, true);
    expect(shouldRepairWatcher({ health: quiet, repairedAt: null, now })).toBe(true);
    expect(shouldRepairWatcher({ health: quiet, repairedAt: now - 60_000, now })).toBe(false);
    expect(shouldRepairWatcher({ health: quiet, repairedAt: now - REPAIR_EVERY_MS, now })).toBe(true);
    expect(shouldRepairWatcher({ health: watcherHealth(beat(now), now, true), repairedAt: null, now })).toBe(false);
  });
});

describe('Settings › Startup', () => {
  const fake = () => {
    const calls: Array<Record<string, unknown>> = [];
    const items: LoginItems = {
      set: options => void calls.push(options),
      get: () => ({ openAtLogin: true, status: 'enabled' }),
    };
    const watcherCalls: string[] = [];
    let loaded = false;
    const watcher = {
      enable: async () => {
        watcherCalls.push('enable');
        loaded = true;
      },
      disable: async () => {
        watcherCalls.push('disable');
        loaded = false;
      },
      restart: async () => {
        watcherCalls.push('restart');
        return true;
      },
      status: async () => (loaded ? ('enabled' as const) : ('not-registered' as const)),
    };
    return { calls, items, watcher, watcherCalls };
  };

  it('is on by default, for the app and its plain watcher agent, and takes out the SMAppService one', async () => {
    const { calls, items, watcher, watcherCalls } = fake();
    const file = join(mkdtempSync(join(tmpdir(), 'ava-')), 's.json');
    const view = await new Startup({ file, items, packaged: true, watcher }).apply();
    expect(view).toEqual({ on: true, login: 'enabled', watcher: 'enabled' });
    // The old registration, pinned to the build that made it, is never turned on again
    expect(calls).toEqual([
      { openAtLogin: true },
      { type: 'agentService', serviceName: KEEPALIVE_PLIST, openAtLogin: false },
    ]);
    expect(watcherCalls).toEqual(['enable']);
  });

  it('keeps his off, and turns both off', async () => {
    const { calls, items, watcher, watcherCalls } = fake();
    const file = join(mkdtempSync(join(tmpdir(), 'ava-')), 's.json');
    const view = await new Startup({ file, items, packaged: true, watcher }).set(false);
    expect(view).toEqual({ on: false, login: 'off', watcher: 'off' });
    expect(calls.every(call => call.openAtLogin === false)).toBe(true);
    expect(watcherCalls).toEqual(['disable']);
    expect(await new Startup({ file, items, packaged: true, watcher }).wanted()).toBe(false);
  });

  it('starts a quiet watcher again only while he wants Ava kept running', async () => {
    const { items, watcher, watcherCalls } = fake();
    const file = join(mkdtempSync(join(tmpdir(), 'ava-')), 's.json');
    expect(await new Startup({ file, items, packaged: true, watcher }).repairWatcher()).toBe(true);
    expect(watcherCalls).toEqual(['restart']);
    await new Startup({ file, items, packaged: true, watcher }).set(false);
    watcherCalls.length = 0;
    expect(await new Startup({ file, items, packaged: true, watcher }).repairWatcher()).toBe(false);
    expect(await new Startup({ file: `${file}.x`, items, packaged: false, watcher }).repairWatcher()).toBe(false);
    expect(watcherCalls).toEqual([]);
  });

  it('has no watcher when run from source', async () => {
    const { calls, items, watcherCalls } = fake();
    const view = await new Startup({
      file: join(mkdtempSync(join(tmpdir(), 'ava-')), 's.json'),
      items,
      packaged: false,
    }).apply();
    expect(view.watcher).toBeNull();
    expect(calls).toEqual([{ openAtLogin: true }]);
    expect(watcherCalls).toEqual([]);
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

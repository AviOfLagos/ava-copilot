import { describe, expect, it } from 'vitest';
import { watcherLine } from '../keep-running-text';

describe('the watcher line in Settings › Startup', () => {
  const now = 1_000_000_000;
  it('says plainly whether the watcher is on, and says nothing when there is none', () => {
    expect(watcherLine({ newBuild: false, watcher: { state: 'running', seenAt: now - 12_000 } }, now)).toBe(
      'Watcher: on. It last checked on Ava 12 s ago, and opens Ava again if it stops.',
    );
    expect(watcherLine({ newBuild: false, watcher: { state: 'running', seenAt: now } }, now)).toContain('just now');
    expect(watcherLine({ newBuild: false, watcher: { state: 'not-running', seenAt: null } }, now)).toBe(
      'Watcher: not running. Ava has asked macOS to start it again. If this stays, turn the switch below off and on.',
    );
    expect(watcherLine({ newBuild: false, watcher: { state: 'not-running', seenAt: now - 60_000 } }, now)).toMatch(
      /^Watcher: not running since /,
    );
    expect(watcherLine({ newBuild: false, watcher: { state: 'none', seenAt: null } }, now)).toBeNull();
  });
});

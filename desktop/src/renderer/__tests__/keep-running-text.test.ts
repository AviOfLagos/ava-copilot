import { describe, expect, it } from 'vitest';
import { watcherLine } from '../keep-running-text';

describe('the watcher line in Settings › Startup', () => {
  const now = 1_000_000_000;
  it('says plainly whether the watcher is on, and says nothing when there is none', () => {
    expect(watcherLine({ newBuild: false, watcher: { state: 'running', seenAt: now - 12_000 } }, now)).toBe(
      'Ava’s helper is on. It last checked on Ava 12 s ago, and opens Ava again if it stops.',
    );
    expect(watcherLine({ newBuild: false, watcher: { state: 'running', seenAt: now } }, now)).toContain('just now');
    expect(watcherLine({ newBuild: false, watcher: { state: 'not-running', seenAt: null } }, now)).toBe(
      'Ava’s helper, which opens Ava again if it stops, is off. Ava has asked your Mac to start it again. If this stays, turn the switch below off and on.',
    );
    expect(watcherLine({ newBuild: false, watcher: { state: 'not-running', seenAt: now - 60_000 } }, now)).toMatch(
      /^Ava’s helper, which opens Ava again if it stops, is off since /,
    );
    expect(watcherLine({ newBuild: false, watcher: { state: 'none', seenAt: null } }, now)).toBeNull();
    // Hand QA 2026-12-08: no "Watcher" or "macOS" jargon in what he reads
    for (const state of ['running', 'not-running'] as const) {
      expect(watcherLine({ newBuild: false, watcher: { state, seenAt: now } }, now)).not.toMatch(/Watcher|macOS/);
    }
  });
});

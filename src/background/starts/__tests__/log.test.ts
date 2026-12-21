import { describe, expect, it } from 'vitest';
import { describeCut, START_LOG_KEY, START_LOG_MAX, StartLog } from '../log';

/** A session area in memory, as chrome.storage.session keeps it across service-worker restarts. */
function area() {
  const items: Record<string, unknown> = {};
  return {
    items,
    get: async (key: string) => ({ [key]: items[key] }),
    set: async (changes: Record<string, unknown>) => void Object.assign(items, changes),
  };
}

describe('the start log (#41)', () => {
  it('keeps each start, why, and how long after the last', async () => {
    const session = area();
    const log = new StartLog(session);
    await log.started(1_000);
    await log.because('browser_start');
    // The service worker restarts: a new log object on the same session area
    const next = new StartLog(session);
    await next.started(31_000);
    expect(await next.entries()).toEqual([
      { at: 1_000, reason: 'browser_start', sinceLastMs: null },
      { at: 31_000, reason: 'wake', sinceLastMs: 30_000 },
    ]);
  });

  it('notes what a stop cut off, in one plain line', async () => {
    const log = new StartLog(area());
    await log.started(1_000);
    await log.started(13_000);
    const entry = await log.cut('a WhatsApp answer', 'voice_making', 9_000);
    expect(entry?.cut).toEqual({ what: 'a WhatsApp answer', phase: 'voice_making', ms: 9_000 });
    expect(describeCut(entry!)).toBe(
      'The background restarted with a WhatsApp answer on its way (voice making, last heard of 9 s before; start: wake, 12 s after the last start)',
    );
  });

  it('keeps the newest few', async () => {
    const session = area();
    const log = new StartLog(session);
    for (let i = 0; i < START_LOG_MAX + 5; i++) await log.started(i);
    const entries = session.items[START_LOG_KEY] as unknown[];
    expect(entries).toHaveLength(START_LOG_MAX);
  });
});

import { DatabaseSync } from 'node:sqlite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { localDay, promptNow } from '../assistant/clock';
import { memoryPromptBlock } from '../memory/facts';
import { localTime } from '../assistant/tools';
import { memoryLogger } from '../log';
import { JobRunner } from '../jobs/runner';
import { scheduleWords } from '../jobs/schedule';
import { JobStore } from '../jobs/store';

// Sunday 13 December 2026, 05:00 in Lagos (UTC+1), the morning Ava said it was 4 a.m.
const SUNDAY_5AM_LAGOS = Date.UTC(2026, 11, 13, 4, 0);
const LAGOS = 'Africa/Lagos';

let savedTz: string | undefined;
beforeAll(() => {
  savedTz = process.env.TZ;
  process.env.TZ = LAGOS;
});
afterAll(() => {
  if (savedTz === undefined) delete process.env.TZ;
  else process.env.TZ = savedTz;
});

describe('the time Ava is told', () => {
  it('is his clock with the zone named, not UTC', () => {
    expect(Intl.DateTimeFormat().resolvedOptions().timeZone).toBe(LAGOS);
    const now = promptNow(SUNDAY_5AM_LAGOS, LAGOS);
    expect(now).toBe('Sunday, 13 December 2026 at 05:00 (Africa/Lagos, UTC+01:00)');
    expect(now).not.toMatch(/04:00/);
    expect(promptNow(Date.UTC(2026, 11, 13, 4, 0), 'UTC')).toMatch(/04:00 \(UTC, UTC\)$/);
  });
});

describe('a reminder for Monday 14 December at 10:00 in Lagos', () => {
  it('fires at 10:00 Lagos (09:00 UTC), not an hour early or late', async () => {
    let now = SUNDAY_5AM_LAGOS;
    const ran: number[] = [];
    const store = new JobStore(new DatabaseSync(':memory:'));
    // No timeZone given: the runner takes the Mac's, here TZ=Africa/Lagos
    const runner = new JobRunner({
      store,
      assistant: {
        ready: () => true,
        runAgent: async () => {
          ran.push(now);
          return 'Reminded.';
        },
      },
      browserNeeded: () => false,
      plainError: error => (error as Error).message,
      needsFix: () => false,
      log: memoryLogger(),
      now: () => now,
    });
    const tick = () => (runner as unknown as { tick(): void }).tick();
    try {
      const at = localTime('2026-12-14 10:00', LAGOS);
      expect(at).toBe(Date.UTC(2026, 11, 14, 9, 0));
      const job = runner.create({
        title: 'Call at 16:24',
        instructions: 'Remind him of the 16:24 call.',
        schedule: { kind: 'once', at: at! },
        origin: 'whatsapp',
        proposed: false,
      });
      expect(scheduleWords(job.schedule, LAGOS)).toBe('14 Dec 2026, 10:00');
      expect(store.get(job.id)!.nextAt).toBe(Date.UTC(2026, 11, 14, 9, 0));

      // 09:59 Lagos: not yet
      now = Date.UTC(2026, 11, 14, 8, 59);
      tick();
      await runner.settled();
      expect(ran).toEqual([]);

      // 10:00 Lagos: now
      now = Date.UTC(2026, 11, 14, 9, 0);
      tick();
      await runner.settled();
      expect(ran).toEqual([Date.UTC(2026, 11, 14, 9, 0)]);
    } finally {
      await runner.stop();
    }
  });
});

describe('dates Ava is told', () => {
  // 00:30 Monday in Lagos is still Sunday in UTC
  const MONDAY_0030_LAGOS = Date.UTC(2026, 11, 13, 23, 30);

  it('are days on his clock, not UTC', () => {
    expect(localDay(MONDAY_0030_LAGOS)).toBe('2026-12-14');
    expect(localDay(MONDAY_0030_LAGOS, 'UTC')).toBe('2026-12-13');
  });

  it('dates a remembered fact on his day', () => {
    const block = memoryPromptBlock({
      facts: [{ id: 'f1', text: 'Prefers calls after lunch', category: 'preference', updatedAt: MONDAY_0030_LAGOS }],
    });
    expect(block).toMatch(/\(since 2026-12-14\)/);
  });
});

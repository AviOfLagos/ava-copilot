import { afterEach, describe, expect, it } from 'vitest';
import { DESKTOP_TODAY_ROUTES, desktopTodayReplySchema } from '@protocol';
import { summarizeDay } from '../today/summary';
import { startTestBrain } from './helpers';

const DAY = Date.UTC(2026, 11, 4);
const H = 60 * 60_000;

describe('summarizeDay', () => {
  it('counts his asks by where, Ava’s steps by tool, runs, calls and their hours; nothing from yesterday', () => {
    const today = summarizeDay({
      dayStart: DAY,
      now: DAY + 14 * H,
      messages: [
        { conversation: 'dc_1', role: 'user', at: DAY + 9 * H, tools: [] },
        {
          conversation: 'dc_1',
          role: 'assistant',
          at: DAY + 9 * H + 1,
          tools: [{ name: 'search' }, { name: 'search' }],
        },
        { conversation: 'wa:me', role: 'user', at: DAY + 10 * H, tools: [] },
        { conversation: 'wa:me', role: 'assistant', at: DAY + 10 * H + 1, tools: [{ name: 'send_file' }] },
        { conversation: 'dc_2', role: 'user', at: DAY - H, tools: [] },
        // A task's run: Ava's prompt is not his ask; her steps still count
        { conversation: 'job:abc', role: 'user', at: DAY + 11 * H, tools: [] },
        { conversation: 'job:abc', role: 'assistant', at: DAY + 11 * H + 1, tools: [{ name: 'search' }] },
      ],
      runs: [
        { startedAt: DAY + 11 * H, status: 'done' },
        { startedAt: DAY + 12 * H, status: 'failed' },
        { startedAt: DAY + 13 * H, status: 'running' },
      ],
      meetings: [
        { startedAt: DAY - 30 * 60_000, endedAt: DAY + 30 * 60_000 },
        { startedAt: DAY + 13 * H, endedAt: null },
        { startedAt: DAY - 3 * H, endedAt: DAY - 2 * H },
      ],
      waiting: { approvals: 2, tasks: 1 },
    });
    expect(today.asks).toEqual({ app: 1, whatsapp: 1 });
    expect(today.answers).toBe(2);
    expect(today.steps).toBe(4);
    expect(today.tools).toEqual([
      { name: 'search', share: 3 / 4 },
      { name: 'send_file', share: 1 / 4 },
    ]);
    expect(today.runs).toEqual({ done: 1, failed: 1, other: 1 });
    // The call from last night counts from midnight; the one running counts until now
    expect(today.calls).toBe(2);
    expect(today.callMinutes).toBe(30 + 60);
    expect(today.hours[0].call).toBe(true);
    expect(today.hours[13].call).toBe(true);
    expect(today.hours[9]).toEqual({ asks: 1, steps: 2, call: false });
    expect(today.waiting).toEqual({ approvals: 2, tasks: 1 });
  });

  it('a day with nothing in it is all zeros, not a guess', () => {
    const today = summarizeDay({
      dayStart: DAY,
      now: DAY + H,
      messages: [],
      runs: [],
      meetings: [],
      waiting: { approvals: 0, tasks: 0 },
    });
    expect(today.steps).toBe(0);
    expect(today.tools).toEqual([]);
    expect(today.hours).toHaveLength(24);
  });
});

describe('today route', () => {
  let test: Awaited<ReturnType<typeof startTestBrain>>;
  afterEach(async () => test?.stop());

  it('answers the window with today, refuses another day and the extension’s token', async () => {
    test = await startTestBrain();
    const app = test.brain.desktopToken;
    const ask = (body: unknown, token: string | null = app) =>
      test.api(DESKTOP_TODAY_ROUTES.read, { method: 'POST', origin: null, token, body: JSON.stringify(body) });
    const midnight = new Date();
    midnight.setHours(0, 0, 0, 0);
    const reply = await ask({ dayStart: midnight.getTime() });
    expect(reply.status).toBe(200);
    const today = desktopTodayReplySchema.parse(await reply.json());
    expect(today.hours).toHaveLength(24);
    expect((await ask({ dayStart: midnight.getTime() - 3 * 24 * H })).status).toBe(400);
    expect((await ask({ dayStart: Date.now() + H })).status).toBe(400);
    await test.pair();
    expect(
      (
        await test.api(DESKTOP_TODAY_ROUTES.read, {
          method: 'POST',
          body: JSON.stringify({ dayStart: midnight.getTime() }),
        })
      ).status,
    ).not.toBe(200);
  });
});

import { describe, expect, it } from 'vitest';
import {
  DESKTOP_CALENDAR_ROUTES,
  DESKTOP_INTERACTIONS_ROUTES,
  desktopCalendarTodayReplySchema,
  interactionsWaitingReplySchema,
} from '@protocol';
import type { MacEvent } from '@protocol';
import { AvaStore } from '../assistant/store';
import { calendarRoutes } from '../calendar/routes';
import type { MacCalendarReader } from '../calendar/macos';
import { interactionsRoutes } from '../interactions/routes';
import { InteractionsStore } from '../interactions/store';
import type { Route, RouteContext } from '../http/server';

// Made-up records only: the repo is public (#418)
const HOUR = 60 * 60_000;
const DAY_START = 1_800_000_000_000;

async function call(routes: Route[], path: string, body: unknown = {}) {
  const route = routes.find(item => item.path === path)!;
  const result = await route.handler({ body } as RouteContext);
  if (result.kind !== 'json') throw new Error('not json');
  return result.body;
}

describe('what waits for his click, for Home (#418)', () => {
  const setup = () => {
    let now = DAY_START;
    const store = new AvaStore(':memory:');
    const interactions = new InteractionsStore(store.database, () => now);
    const open = (id: string, chatId: string, at: number, ask?: string) =>
      interactions.opened({
        id,
        chatId,
        action: 'Send a message, with:\n{"to":"Sam"}',
        code: '1234',
        canAlways: false,
        card: ask
          ? { ask, effect: 'Sends it', final: true, where: null, payload: '', payloadCut: false, why: 'sends' }
          : null,
        createdAt: at,
        expiresAt: at + HOUR,
      });
    const routes = interactionsRoutes({
      assistant: { answerInteraction: () => false } as never,
      interactions,
      chatTitle: chatId => (chatId === 'dc_aaaaaaaa01' ? 'Launch plan' : null),
    });
    return { interactions, open, routes, advance: (ms: number) => (now += ms) };
  };

  it('lists open requests across chats, newest first, with the chat’s name and the card’s question', async () => {
    const { open, routes, interactions, advance } = setup();
    open('int_aaaaaaaa01', 'dc_aaaaaaaa01', DAY_START - 2000, 'Send Sam the press list?');
    open('int_aaaaaaaa02', 'dc_bbbbbbbb02', DAY_START - 1000);
    open('int_aaaaaaaa03', 'dc_aaaaaaaa01', DAY_START - 3000, 'Post the update?');
    interactions.settled('int_aaaaaaaa03', 'answered', 'window', 'once');
    const reply = interactionsWaitingReplySchema.parse(await call(routes, DESKTOP_INTERACTIONS_ROUTES.waiting));
    expect(reply.total).toBe(2);
    expect(reply.items.map(item => [item.id, item.chatTitle, item.title])).toEqual([
      ['int_aaaaaaaa02', null, 'Send a message, with: {"to":"Sam"}'],
      ['int_aaaaaaaa01', 'Launch plan', 'Send Sam the press list?'],
    ]);
    // Past its time it no longer waits
    advance(HOUR);
    expect(interactionsWaitingReplySchema.parse(await call(routes, DESKTOP_INTERACTIONS_ROUTES.waiting)).total).toBe(0);
  });

  it('only reads: the route settles nothing', async () => {
    const { open, routes, interactions } = setup();
    open('int_aaaaaaaa01', 'dc_aaaaaaaa01', DAY_START - 1000, 'Send it?');
    await call(routes, DESKTOP_INTERACTIONS_ROUTES.waiting);
    expect(interactions.forChat('dc_aaaaaaaa01')[0]?.status).toBe('open');
  });
});

describe('the rest of today, for Home (#418)', () => {
  const event = (title: string, start: number, end: number, fields: Partial<MacEvent> = {}): MacEvent => ({
    id: title,
    calendarId: 'c1',
    calendar: 'Work',
    title,
    start,
    end,
    allDay: false,
    location: 'Room 4',
    notes: 'private notes',
    url: null,
    joinUrl: null,
    ...fields,
  });
  const reader = (access: string, events: MacEvent[]) => {
    const asked: [number, number][] = [];
    const calendar = {
      status: async () => ({ access }),
      request: async () => {
        throw new Error('Home never asks macOS');
      },
      events: async (from: number, to: number) => {
        asked.push([from, to]);
        return { access, events, truncated: false };
      },
    } as unknown as MacCalendarReader;
    return { calendar, asked };
  };
  const day = { from: DAY_START, to: DAY_START + 24 * HOUR };

  it('gives what is left of the day, all-day first, titles and times only', async () => {
    const { calendar } = reader('granted', [
      event('Standup', DAY_START + 9 * HOUR, DAY_START + 9.25 * HOUR),
      event('Design review', DAY_START + 14 * HOUR, DAY_START + 15 * HOUR, { joinUrl: 'https://meet.google.com/x' }),
      event('Launch day', DAY_START, DAY_START + 24 * HOUR, { allDay: true }),
      event('Lunch', DAY_START + 12 * HOUR, DAY_START + 13 * HOUR),
    ]);
    const routes = calendarRoutes({ calendar, now: () => DAY_START + 10 * HOUR });
    const reply = desktopCalendarTodayReplySchema.parse(await call(routes, DESKTOP_CALENDAR_ROUTES.today, day));
    expect(reply.events.map(item => [item.title, item.call])).toEqual([
      ['Launch day', false],
      ['Lunch', false],
      ['Design review', true],
    ]);
    expect(JSON.stringify(reply)).not.toContain('private notes');
    expect(JSON.stringify(reply)).not.toContain('meet.google.com');
    expect(JSON.stringify(reply)).not.toContain('Room 4');
  });

  it('says when it may not read the calendar, and never asks macOS', async () => {
    const { calendar, asked } = reader('not_determined', []);
    const routes = calendarRoutes({ calendar });
    const reply = desktopCalendarTodayReplySchema.parse(await call(routes, DESKTOP_CALENDAR_ROUTES.today, day));
    expect(reply).toEqual({ ok: true, access: 'not_determined', events: [], more: 0 });
    expect(asked).toEqual([]);
  });

  it('refuses more than a day', async () => {
    const { calendar } = reader('granted', []);
    const routes = calendarRoutes({ calendar });
    await expect(
      call(routes, DESKTOP_CALENDAR_ROUTES.today, { from: DAY_START, to: DAY_START + 30 * 24 * HOUR }),
    ).rejects.toMatchObject({ kind: 'invalid' });
  });
});

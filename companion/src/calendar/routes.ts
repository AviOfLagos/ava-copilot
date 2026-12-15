import {
  CALENDAR_ROUTES,
  calendarEventsRequestSchema,
  DESKTOP_CALENDAR_ROUTES,
  DESKTOP_TODAY_EVENTS,
  desktopCalendarTodayRequestSchema,
} from '@protocol';
import { fail } from '../errors';
import { json } from '../http/server';
import type { Route } from '../http/server';
import type { MacCalendarReader } from './macos';

// A day, with room for a clock change
const DAY_MAX_MS = 26 * 60 * 60_000;

/**
 * The Mac's Calendar, read-only: every route needs the paired extension (auth 'api'), except whether access is given,
 * macOS's own prompt for it, and the rest of today for Home (#418), which the Ava app's window may ask too (auth
 * 'desktop'). The window gets only titles and times, never notes, attendees or links.
 */
export function calendarRoutes(deps: { calendar: MacCalendarReader; now?: () => number }): Route[] {
  const { calendar, now = Date.now } = deps;
  const status = (read: Awaited<ReturnType<MacCalendarReader['status']>>) =>
    json({ ok: true, access: read.access, calendars: read.calendars, message: read.message, lost: read.lost === true });
  return [
    {
      method: 'POST',
      path: DESKTOP_CALENDAR_ROUTES.status,
      name: 'desktop.calendar.status',
      auth: 'desktop',
      rate: 'read',
      async handler() {
        return status(await calendar.status());
      },
    },
    {
      method: 'POST',
      path: DESKTOP_CALENDAR_ROUTES.request,
      name: 'desktop.calendar.request',
      auth: 'desktop',
      rate: 'run',
      async handler() {
        return status(await calendar.request());
      },
    },
    {
      method: 'POST',
      path: DESKTOP_CALENDAR_ROUTES.today,
      name: 'desktop.calendar.today',
      auth: 'desktop',
      rate: 'read',
      async handler({ body }) {
        const parsed = desktopCalendarTodayRequestSchema.safeParse(body);
        if (!parsed.success || parsed.data.to <= parsed.data.from || parsed.data.to - parsed.data.from > DAY_MAX_MS)
          fail('invalid', 'Today is one day, from its start to its end.');
        const { access } = await calendar.status();
        // Never ask macOS from here: Home only reads, the prompt is his click in Settings or Get Ava ready
        if (access !== 'granted') return json({ ok: true, access, events: [], more: 0 });
        const at = now();
        const left = (await calendar.events(parsed.data.from, parsed.data.to, null)).events
          // An all-day event belongs to the day it overlaps; a timed one only while it has not ended
          .filter(event => (event.allDay ? event.end > parsed.data.from : event.end > at))
          .sort((a, b) => Number(b.allDay) - Number(a.allDay) || a.start - b.start);
        return json({
          ok: true,
          access,
          events: left.slice(0, DESKTOP_TODAY_EVENTS).map(event => ({
            title: event.title.slice(0, 200),
            start: event.start,
            end: event.end,
            allDay: event.allDay,
            calendar: event.calendar.slice(0, 200),
            call: event.joinUrl !== null,
          })),
          more: Math.max(0, left.length - DESKTOP_TODAY_EVENTS),
        });
      },
    },
    {
      method: 'POST',
      path: CALENDAR_ROUTES.status,
      name: 'calendar.status',
      auth: 'api',
      rate: 'read',
      async handler() {
        return status(await calendar.status());
      },
    },
    {
      method: 'POST',
      path: CALENDAR_ROUTES.request,
      name: 'calendar.request',
      auth: 'api',
      rate: 'run',
      async handler() {
        return status(await calendar.request());
      },
    },
    {
      method: 'POST',
      path: CALENDAR_ROUTES.events,
      name: 'calendar.events',
      auth: 'api',
      rate: 'read',
      async handler({ body }) {
        const parsed = calendarEventsRequestSchema.safeParse(body);
        if (!parsed.success) fail('invalid', 'The calendar request is not valid (a window of up to 32 days).');
        const read = await calendar.events(parsed.data.from, parsed.data.to, parsed.data.calendarIds);
        return json({ ok: true, events: read.events, truncated: read.truncated });
      },
    },
  ];
}

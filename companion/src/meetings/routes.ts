import {
  BRAIN_MEETINGS_ROUTES,
  DESKTOP_MEETINGS_ROUTES,
  brainMeetingsChangesRequestSchema,
  desktopMeetingItemRequestSchema,
  desktopMeetingsListRequestSchema,
} from '@protocol';
import { fail } from '../errors';
import { json } from '../http/server';
import type { Route } from '../http/server';
import type { MeetingStore } from './store';

/**
 * Meetings in the Ava window (docs/desktop-port.md §3, wave 2 "meetings"): the paired extension sends its finished
 * meetings (auth 'api'), and the window lists, searches and opens them (auth 'desktop'). Read only: recording, joining
 * and changing a meeting stay in the browser.
 *
 * `imported` is whether he imported his data into Ava Brain (D7d): meetings come on the same click, so before it (or
 * after Ava Brain was reset) none is kept and the extension is told to send none.
 */
export function meetingRoutes(deps: { store: MeetingStore; imported: () => boolean; now: () => number }): Route[] {
  const { store, imported, now } = deps;
  return [
    {
      method: 'POST',
      path: BRAIN_MEETINGS_ROUTES.changes,
      name: 'meetings.changes',
      auth: 'api',
      rate: 'desktop',
      maxBodyBytes: 4_000_000,
      async handler({ body }) {
        const parsed = brainMeetingsChangesRequestSchema.safeParse(body);
        if (!parsed.success) fail('invalid', 'The request is not valid.');
        if (!imported()) {
          if (store.count()) store.clear();
          return json({ ok: true, imported: false, count: 0 });
        }
        const change = parsed.data;
        if (!change.meetings.length && !change.keep) {
          store.touch(now());
          return json({ ok: true, imported: true, count: store.count() });
        }
        return json({ ok: true, imported: true, count: store.applyChanges(change, now()) });
      },
    },
    {
      method: 'POST',
      path: DESKTOP_MEETINGS_ROUTES.list,
      name: 'desktop.meetings',
      auth: 'desktop',
      rate: 'desktop',
      async handler({ body }) {
        const parsed = desktopMeetingsListRequestSchema.safeParse(body ?? {});
        if (!parsed.success) fail('invalid', 'The request is not valid.');
        const found = store.search(parsed.data.query, undefined, parsed.data.workspace);
        return json({
          ok: true,
          imported: imported(),
          receivedAt: store.receivedAt(),
          live: store.live(now()),
          total: store.count(),
          ...found,
        });
      },
    },
    {
      method: 'POST',
      path: DESKTOP_MEETINGS_ROUTES.item,
      name: 'desktop.meeting',
      auth: 'desktop',
      rate: 'desktop',
      async handler({ body }) {
        const parsed = desktopMeetingItemRequestSchema.safeParse(body ?? {});
        if (!parsed.success) fail('invalid', 'The request is not valid.');
        const meeting = store.get(parsed.data.id);
        if (!meeting) fail('not_found', 'That meeting is no longer in Ava Brain.');
        return json({ ok: true, meeting });
      },
    },
  ];
}

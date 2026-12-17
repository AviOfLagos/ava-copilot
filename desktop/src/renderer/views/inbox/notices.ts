import type { DesktopInboxItem } from '@protocol';
import type { OpenTarget } from '../../../shared/targets';

/**
 * Mac notifications for the Inbox (docs/desktop-parity.md, Notifications): a new approval, which waits for his click,
 * and a new high-priority item. While the browser is open the extension already raises a notification for a
 * high-priority item, so the app only adds approvals then. As in the extension, at most one every two minutes, and
 * only the item's title (never its body, which comes from outside). Pure, so it is tested without a window.
 */

// As the extension's NOTIFY_MIN_GAP_MS (src/background/inbox/constants.ts)
export const NOTICE_GAP_MS = 2 * 60_000;
const TITLE_MAX = 200;
// Ids remembered, the newest kept
const SEEN_MAX = 5000;

export interface NoticeState {
  // Items already seen; null before the first read, which only learns what is there
  seen: Set<string> | null;
  lastAt: number;
}

export interface Notice {
  title: string;
  body: string;
  tag: string;
  // What its click opens: the one item, or the Inbox's unread for several
  target: OpenTarget;
}

// A question Ava's turn stopped waiting on (#434): one reminder, browser open or not (Ava Brain's data/views.ts)
const stillWaiting = (item: DesktopInboxItem) => item.id.startsWith('int:') && item.id.endsWith(':still');

const waitsForHim = (item: DesktopInboxItem, browserOpen: boolean) =>
  item.status === 'unread' &&
  (item.kind === 'approval' || stillWaiting(item) || (item.priority === 'high' && !browserOpen));

/** The notification to show for this read of the Inbox, if any, and the state for the next one. */
export function inboxNotice(
  state: NoticeState,
  items: DesktopInboxItem[],
  browserOpen: boolean,
  now: number,
): { notice: Notice | null; state: NoticeState } {
  // Before Ava Brain has the Inbox (an empty first answer), nothing is learned yet: the first real list is not "new"
  if (!state.seen && !items.length) return { notice: null, state };
  // Every id ever seen, so an item that drops out of the newest ones and comes back is not raised again
  const seen = new Set([...(state.seen ?? []), ...items.map(item => item.id)]);
  if (seen.size > SEEN_MAX) for (const id of [...seen].slice(0, seen.size - SEEN_MAX)) seen.delete(id);
  if (!state.seen) return { notice: null, state: { seen, lastAt: state.lastAt } };
  const fresh = items.filter(item => !state.seen!.has(item.id) && waitsForHim(item, browserOpen));
  // A burst inside the gap is not shown later: the badge and the Inbox still say it
  if (!fresh.length || now - state.lastAt < NOTICE_GAP_MS)
    return { notice: null, state: { seen, lastAt: state.lastAt } };
  const approvals = fresh.filter(item => item.kind === 'approval').length;
  const first = fresh[0];
  const notice: Notice =
    fresh.length === 1
      ? {
          title: first.kind === 'approval' ? 'Ava needs your OK' : stillWaiting(first) ? first.title : 'Ava: needs you',
          // Fixed words for a waiting question: the question itself may name a person
          body: stillWaiting(first)
            ? 'Answer her question in the chat, and she carries on.'
            : first.title.slice(0, TITLE_MAX),
          tag: `inbox:${first.id}`,
          target: { view: 'inbox', id: first.id },
        }
      : {
          title: approvals ? 'Ava needs your OK' : 'Ava: needs you',
          body: `${fresh.length} things wait in the Inbox${approvals ? `, ${approvals} for your OK` : ''}.`,
          tag: 'inbox:many',
          target: { view: 'inbox', id: null },
        };
  return { notice, state: { seen, lastAt: now } };
}

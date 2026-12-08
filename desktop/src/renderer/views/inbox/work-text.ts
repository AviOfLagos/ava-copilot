import type { DesktopInboxItem, DesktopTask } from '@protocol';

/**
 * Words the Inbox, Tasks and People views share (docs/desktop-port.md §3, "work"), in the extension's words so he
 * finds the same thing in both. Plain functions, tested on their own.
 */

/** "5 min ago", "yesterday": short, in his language. */
export function ago(at: number, now: number): string {
  const format = new Intl.RelativeTimeFormat(undefined, { numeric: 'auto', style: 'short' });
  const seconds = Math.round((at - now) / 1000);
  const abs = Math.abs(seconds);
  if (abs < 60) return format.format(seconds, 'second');
  if (abs < 3600) return format.format(Math.round(seconds / 60), 'minute');
  if (abs < 86_400) return format.format(Math.round(seconds / 3600), 'hour');
  return format.format(Math.round(seconds / 86_400), 'day');
}

/** Where Ava Brain's copy came from, and whether the browser keeps it current; null when all is well. */
export function freshness(view: { importedAt: number | null; live: boolean }, editable = true): string | null {
  if (view.importedAt === null) {
    return 'Nothing here from your browser yet. In your browser, click the Ava icon, open Settings › Ava Brain and click Import into Ava Brain. You do this once; it stays up to date after that.';
  }
  if (!view.live) {
    return editable
      ? 'The browser is closed, so this is how it was when it was last open. What you change here reaches it when it opens.'
      : 'The browser is closed, so this is how it was when it was last open.';
  }
  return null;
}

export const PENDING = 'Waiting for the browser';

/** A short label for an Inbox item's source id, as the extension's Inbox shows it. */
export function sourceLabel(source: string): string {
  if (source === 'whatsapp-web' || source === 'whatsapp-bulk') return 'WhatsApp';
  if (source === 'slack-web') return 'Slack';
  if (source === 'gmail-web') return 'Gmail';
  if (source.startsWith('workflow:')) return 'Workflow';
  if (source.startsWith('agent:')) return 'Agent';
  if (source === 'system') return 'System';
  if (source === 'people') return 'People';
  if (source === 'workspaces') return 'Workspaces';
  if (source === 'followups') return 'Follow-ups';
  if (source === 'meetings') return 'Meetings';
  // An id nobody named yet reads as words, never as a raw key ("mail-round" as "Mail round")
  const words = source.replace(/[-_:]+/g, ' ').trim();
  return words ? words.charAt(0).toUpperCase() + words.slice(1) : 'Ava';
}

export type InboxFilter = 'all' | 'unread' | 'approvals';

/** An approval still waits for his answer (amber means only that). */
export const waitsForAnswer = (item: DesktopInboxItem) => item.kind === 'approval' && item.status !== 'done';

/** The list under a filter, newest first; done items only under All, as the extension's Inbox does. */
export function filterInbox(items: readonly DesktopInboxItem[], filter: InboxFilter): DesktopInboxItem[] {
  return items
    .filter(item =>
      filter === 'unread' ? item.status === 'unread' : filter === 'approvals' ? waitsForAnswer(item) : true,
    )
    .sort((a, b) => b.updatedAt - a.updatedAt);
}

/** What the rail's badge counts on Inbox: unread items and approvals waiting for him. */
export function inboxWaiting(items: readonly DesktopInboxItem[]): number {
  return items.filter(item => item.status === 'unread' || waitsForAnswer(item)).length;
}

export type TaskTab = DesktopTask['status'];

/** Where a task came from, as the task board says it. */
export function taskFrom(from: string | null): string | null {
  switch (from) {
    case 'meeting':
      return 'From a meeting';
    case 'chat':
      return 'From a chat';
    case 'voice':
      return 'Said by voice';
    case 'manual':
      return 'Added by you';
    case 'note':
      return 'From your notes';
    case 'summary':
      return 'From a summary';
    case 'whatsapp':
      return 'From WhatsApp';
    default:
      return null;
  }
}

/** A tab's tasks: due first (soonest), then the newest. */
export function tasksIn(tasks: readonly DesktopTask[], tab: TaskTab): DesktopTask[] {
  return tasks
    .filter(task => task.status === tab)
    .sort((a, b) => {
      if (tab === 'open' && (a.due || b.due)) {
        if (!a.due) return 1;
        if (!b.due) return -1;
        if (a.due !== b.due) return a.due < b.due ? -1 : 1;
      }
      return b.updatedAt - a.updatedAt;
    });
}

/** The empty line of a tab, the board's own words. */
export const TASKS_EMPTY: Record<TaskTab, string> = {
  open: 'Say "Ava, note a task for…" on a call, or add one in your browser.',
  done: 'Tasks you finish move here.',
  dropped: 'Tasks you drop move here, in case you want one back.',
};

/** A date as YYYY-MM-DD on this Mac's calendar, as task due dates are written. */
export const localDay = (date: Date) =>
  `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;

/** Open tasks due on `today` or before: what waits for him on Tasks. */
export const tasksDue = (tasks: readonly DesktopTask[], today: string) =>
  tasks.filter(task => task.status === 'open' && task.due && task.due <= today).length;

export type FocusOutcome = { kind: 'item'; item: DesktopInboxItem } | { kind: 'gone' } | { kind: 'list' };

/**
 * What a notification's click shows (views/focus.ts): the item it named, or, when that is no longer there, a plain
 * "it is gone" over the unread ones; a notification about several opens the unread ones.
 */
export function focusOutcome(items: readonly DesktopInboxItem[], id: string | null): FocusOutcome {
  if (!id) return { kind: 'list' };
  const item = items.find(entry => entry.id === id);
  return item ? { kind: 'item', item } : { kind: 'gone' };
}

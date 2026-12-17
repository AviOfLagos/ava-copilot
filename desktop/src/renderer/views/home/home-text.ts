import type { DesktopInboxItem, DesktopTask, DesktopTodayReply, InteractionsWaitingReply } from '@protocol';
import { waitsForAnswer } from '../inbox/work-text';

/** Home (direction B, #417): what waits for his click comes first, then the day so far, then what Ava is doing. */

const WORDS = ['Nothing', 'One thing', 'Two things', 'Three things', 'Four things', 'Five things'];

/** The line under the greeting. */
export function waitingLine(count: number): string {
  if (count === 0) return 'Nothing waits for you.';
  const words = count < WORDS.length ? WORDS[count] : `${count} things`;
  return `${words} ${count === 1 ? 'waits' : 'wait'} for you.`;
}

/** The approvals still waiting, newest first, at most `limit`; and how many there are in all. */
export function waitingItems(
  items: readonly DesktopInboxItem[],
  limit = 4,
): { shown: DesktopInboxItem[]; total: number } {
  const waiting = items.filter(waitsForAnswer).sort((a, b) => b.updatedAt - a.updatedAt);
  return { shown: waiting.slice(0, limit), total: waiting.length };
}

/** Ava's own tasks she is working on now, newest first. */
export function busyTasks(tasks: readonly DesktopTask[], limit = 3): DesktopTask[] {
  return tasks
    .filter(task => task.doing && task.status !== 'done')
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .slice(0, limit);
}

/** The day so far in a few plain rows; an empty day says so rather than showing zeros. */
function didLine(done: DesktopTodayReply['done']): string {
  const finished = done.filter(item => item.status === 'done').length;
  const open = done.length - finished;
  if (!done.length) return '';
  return `${finished} done${open ? `, ${open} not finished` : ''}`;
}

export function todayRows(today: DesktopTodayReply): { label: string; value: string }[] {
  const asked = today.asks.app + today.asks.whatsapp;
  const rows = [
    {
      label: 'You asked',
      value: asked ? `${asked}${today.asks.whatsapp ? ` (${today.asks.whatsapp} on WhatsApp)` : ''}` : '',
    },
    { label: 'Ava answered', value: today.answers ? String(today.answers) : '' },
    // What she did for him (#434): her tasks touched today
    { label: 'Ava did', value: didLine(today.done ?? []) },
    {
      label: 'Tasks run',
      value:
        today.runs.done + today.runs.failed
          ? `${today.runs.done} done${today.runs.failed ? `, ${today.runs.failed} failed` : ''}`
          : '',
    },
    { label: 'Calls', value: today.calls ? `${today.calls} · ${today.callMinutes} min` : '' },
  ];
  return rows.filter(row => row.value);
}

/** One row of "Waiting for you": a request kept in a chat (opens that chat), or an approval from the browser's Inbox. */
export interface WaitingRow {
  key: string;
  title: string;
  where: string;
  at: number;
  opens: { chatId: string } | { inbox: true };
}

/**
 * What waits for his click, newest first (#418): the requests Ava Brain keeps in its chats, and the approvals in his
 * Inbox. Nothing is answered on Home: each row opens where it waits.
 */
export function waitingRows(
  records: readonly InteractionsWaitingReply['items'][number][] | null,
  recordsTotal: number,
  inbox: readonly DesktopInboxItem[],
  limit = 4,
): { shown: WaitingRow[]; total: number; inboxOnly: number } {
  // A browser step that waits is both a kept request and an Inbox approval: only the records are counted. The Inbox's
  // approvals are the list only when this Ava Brain keeps no records (older); else they are named in one line
  const inboxRows = inbox
    .filter(waitsForAnswer)
    .map((item): WaitingRow => ({
      key: item.id,
      title: item.title,
      where: 'Inbox',
      at: item.updatedAt,
      opens: { inbox: true },
    }))
    .sort((a, b) => b.at - a.at);
  if (records === null) return { shown: inboxRows.slice(0, limit), total: inboxRows.length, inboxOnly: 0 };
  const fromChats = records.map((item): WaitingRow => ({
    key: item.id,
    title: item.title,
    where:
      item.kind === 'question'
        ? `Question · ${item.chatTitle ? `“${item.chatTitle}”` : 'a chat'}`
        : item.kind === 'handover'
          ? `Your turn in the browser · ${item.chatTitle ? `“${item.chatTitle}”` : 'a chat'}`
          : item.chatTitle
            ? `In “${item.chatTitle}”`
            : 'In a chat',
    at: item.createdAt,
    opens: { chatId: item.chatId },
  }));
  const rows = fromChats.sort((a, b) => b.at - a.at);
  return { shown: rows.slice(0, limit), total: recordsTotal, inboxOnly: inboxRows.length };
}

/** An event's time in his clock: "All day", "Now, until 3:00 PM" or "2:00 – 3:00 PM". */
export function eventTime(event: { start: number; end: number; allDay: boolean }, now: number): string {
  if (event.allDay) return 'All day';
  const time = (at: number) => new Date(at).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
  if (event.start <= now) return `Now, until ${time(event.end)}`;
  return `${time(event.start)} – ${time(event.end)}`;
}

/** Where his day starts and ends, in his own clock. */
export function dayBounds(now: number): { from: number; to: number } {
  const start = new Date(now);
  start.setHours(0, 0, 0, 0);
  const end = new Date(start);
  end.setDate(end.getDate() + 1);
  return { from: start.getTime(), to: end.getTime() };
}

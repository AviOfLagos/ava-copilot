import type { DesktopInboxItem, DesktopTask, DesktopTodayReply } from '@protocol';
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
export function todayRows(today: DesktopTodayReply): { label: string; value: string }[] {
  const asked = today.asks.app + today.asks.whatsapp;
  const rows = [
    {
      label: 'You asked',
      value: asked ? `${asked}${today.asks.whatsapp ? ` (${today.asks.whatsapp} on WhatsApp)` : ''}` : '',
    },
    { label: 'Ava answered', value: today.answers ? String(today.answers) : '' },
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

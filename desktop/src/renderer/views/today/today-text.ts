import type { DesktopTodayReply } from '@protocol';

/** Midnight where this Mac is, for the day the window shows. */
export function dayStartOf(now: number): number {
  const day = new Date(now);
  day.setHours(0, 0, 0, 0);
  return day.getTime();
}

const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

/** The asks line: "4 in the app, 2 on WhatsApp". */
export function asksLine(asks: DesktopTodayReply['asks']): string {
  const parts = [
    asks.app ? `${asks.app} in the app` : null,
    asks.whatsapp ? `${asks.whatsapp} on WhatsApp` : null,
  ].filter(Boolean);
  return parts.length ? parts.join(', ') : 'Nothing asked yet today';
}

/** Ava's own tasks today: "3 runs: 2 done, 1 failed". */
export function runsLine(runs: DesktopTodayReply['runs']): string {
  const total = runs.done + runs.failed + runs.other;
  if (!total) return 'None ran today';
  const parts = [
    runs.done ? `${runs.done} done` : null,
    runs.failed ? `${runs.failed} failed` : null,
    runs.other ? `${runs.other} still going or stopped` : null,
  ].filter(Boolean);
  return `${plural(total, 'run', 'runs')}: ${parts.join(', ')}`;
}

export function callsLine(calls: number, minutes: number): string {
  if (!calls) return 'No calls today';
  return `${plural(calls, 'call', 'calls')}, ${plural(minutes, 'minute', 'minutes')}`;
}

/** A tool's name as words: "send_file" → "send file". */
export const toolWords = (name: string) => (name === 'other' ? 'other' : name.replace(/[_.-]+/g, ' '));

/** What waits on him, for the top of the page; null when nothing does. */
export function waitingLine(waiting: DesktopTodayReply['waiting']): string | null {
  const parts = [
    waiting.approvals ? `${plural(waiting.approvals, 'approval', 'approvals')} in the Inbox` : null,
    waiting.tasks ? `${plural(waiting.tasks, 'task', 'tasks')} of Ava’s` : null,
  ].filter(Boolean);
  return parts.length ? `Waiting for you: ${parts.join(' and ')}.` : null;
}

/**
 * The model's daily check (#181), when it found the model not answering: said before a task fails on it. Null while
 * it answers, or before a check.
 */
export function modelLine(model: DesktopTodayReply['model'], timeZone?: string): string | null {
  if (!model || model.answering) return null;
  const when = new Date(model.at).toLocaleTimeString('en-GB', { timeZone, timeStyle: 'short' });
  return `Ava’s model (${model.provider}) did not answer its check at ${when}: ${model.message}`;
}

/** A row of "What Ava did" (#434): finished, or still waiting on something. */
export const doneLabel = (status: 'done' | 'open') => (status === 'done' ? 'Done' : 'Not finished');

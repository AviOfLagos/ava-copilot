import type { Job } from '@protocol';

/** Plain words for "Keep watching" on a chat (#434). Ava Brain's jobs/runner.ts decides; this only says it. */

export const WATCH_EVERY_CHOICES: { minutes: 5 | 15 | 30 | 60; label: string }[] = [
  { minutes: 5, label: 'every 5 minutes' },
  { minutes: 15, label: 'every 15 minutes' },
  { minutes: 30, label: 'every 30 minutes' },
  { minutes: 60, label: 'every hour' },
];

export const WATCH_FOR_CHOICES: { hours: 1 | 8 | 24 | 72 | 168; label: string }[] = [
  { hours: 1, label: 'for an hour' },
  { hours: 8, label: 'for 8 hours' },
  { hours: 24, label: 'for a day' },
  { hours: 72, label: 'for 3 days' },
  { hours: 168, label: 'for a week' },
];

export const WATCH_HINT =
  'Ava checks again and again, only looking, until it happens or the time runs out, and tells you here. Say it so it makes sense on its own, e.g. “the PR’s checks turn green”.';

/** The line for a watch that is on: what, how often, until when, and whether it is paused. */
export function watchLine(job: Job, now: number): string {
  const watch = job.watch;
  if (!watch) return '';
  const every =
    WATCH_EVERY_CHOICES.find(choice => choice.minutes === watch.everyMinutes)?.label ??
    `every ${watch.everyMinutes} minutes`;
  const until = new Date(watch.until);
  const sameDay = new Date(now).toDateString() === until.toDateString();
  const when = until.toLocaleString([], sameDay ? { timeStyle: 'short' } : { dateStyle: 'medium', timeStyle: 'short' });
  if (job.paused) return `Paused: ${job.note ?? 'press Resume in Tasks to keep watching.'}`;
  const checks = watch.checks === 1 ? '1 check so far' : `${watch.checks} checks so far`;
  return `Watching ${every} until ${when} (${checks}): ${watch.lookFor}`;
}

import { Cron } from 'croner';
import type { JobSchedule } from '@protocol';

/** When a job's schedule fires next after `after` (ms), in his time zone; null when it never will again. */
export function nextRun(schedule: JobSchedule, after: number, timeZone: string): number | null {
  if (schedule.kind === 'once') return schedule.at > after ? schedule.at : null;
  const [hour, minute] = schedule.time.split(':').map(Number);
  const days = schedule.kind === 'daily' ? '*' : schedule.kind === 'weekdays' ? '1-5' : String(schedule.day);
  try {
    const next = new Cron(`${minute} ${hour} * * ${days}`, { timezone: timeZone, paused: true }).nextRun(
      new Date(after),
    );
    return next ? next.getTime() : null;
  } catch {
    return null;
  }
}

const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

/** A schedule in his words: "every weekday at 09:00". */
export function scheduleWords(schedule: JobSchedule | null, timeZone: string): string {
  if (!schedule) return 'now';
  switch (schedule.kind) {
    case 'once':
      return new Date(schedule.at).toLocaleString('en-GB', { timeZone, dateStyle: 'medium', timeStyle: 'short' });
    case 'daily':
      return `every day at ${schedule.time}`;
    case 'weekdays':
      return `every weekday at ${schedule.time}`;
    case 'weekly':
      return `every ${DAYS[schedule.day]} at ${schedule.time}`;
  }
}

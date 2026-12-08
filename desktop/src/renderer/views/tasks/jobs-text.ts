import type { Job, JobRun, JobSchedule } from '@protocol';

/**
 * The words of "Ava is doing" on the Tasks page (docs/desktop-tasks-browser.md, part 2). Pure, so it is tested
 * without a window. Results are what Ava found, often from pages: shown as plain text.
 */

const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

export const waitsForClick = (job: Job) =>
  job.status === 'running' && Boolean(job.note?.startsWith('Waiting for your click'));

/** The chip on a job: what it is doing now. */
export function jobChip(job: Job): { label: string; tone: 'live' | 'hold' | 'ok' | 'error' | 'muted' } {
  if (waitsForClick(job)) return { label: 'Needs your click', tone: 'hold' };
  switch (job.status) {
    case 'proposed':
      return { label: 'Needs your OK', tone: 'hold' };
    case 'running':
      return { label: 'Working', tone: 'live' };
    case 'queued':
      if (job.paused) return { label: 'Paused', tone: 'muted' };
      return job.attempts > 0 ? { label: 'Trying again', tone: 'muted' } : { label: 'Planned', tone: 'muted' };
    case 'done':
      return { label: 'Done', tone: 'ok' };
    case 'failed':
      return { label: 'Failed', tone: 'error' };
    case 'stopped':
      return { label: 'Stopped', tone: 'muted' };
  }
}

export function scheduleLine(schedule: JobSchedule | null): string {
  if (!schedule) return 'Once, now';
  switch (schedule.kind) {
    case 'once':
      return `Once, ${new Date(schedule.at).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' })}`;
    case 'daily':
      return `Every day at ${schedule.time}`;
    case 'weekdays':
      return `Every weekday at ${schedule.time}`;
    case 'weekly':
      return `Every ${DAYS[schedule.day]} at ${schedule.time}`;
  }
}

/** "Next: today 09:00", "Next: Mon 7 Dec 10:00"; null when nothing is planned. */
export function nextLine(job: Job, now: number): string | null {
  if (job.nextAt === null || job.paused || job.status !== 'queued') return null;
  if (job.nextAt <= now) return 'Next: any moment';
  const at = new Date(job.nextAt);
  const today = new Date(now).toDateString() === at.toDateString();
  const time = at.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
  return today
    ? `Next: today ${time}`
    : `Next: ${at.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' })} ${time}`;
}

/** A repeating job whose last run failed for good: it is queued again, but that run needs his look. */
const lastRunFailed = (job: Job) => job.status === 'queued' && job.attempts === 0 && job.lastRun?.status === 'failed';

/** What needs him: proposals to start, failures, and runs waiting for his click (the rail's badge). */
export const jobsNeedingHim = (jobs: readonly Job[]) =>
  jobs.filter(job => job.status === 'proposed' || job.status === 'failed' || lastRunFailed(job) || waitsForClick(job))
    .length;

/** Active first (working, needs him, planned), then the rest newest first. */
export function sortJobs(jobs: readonly Job[]): Job[] {
  const rank = (job: Job) =>
    waitsForClick(job) || job.status === 'proposed'
      ? 0
      : job.status === 'running'
        ? 1
        : job.status === 'queued'
          ? 2
          : 3;
  return [...jobs].sort((a, b) => rank(a) - rank(b) || b.updatedAt - a.updatedAt);
}

export type JobWhen = 'now' | 'once' | 'daily' | 'weekdays' | 'weekly';

/** The New task form's choice as a schedule; a string when it is not filled in right. */
export function scheduleFrom(
  form: { when: JobWhen; date: string; time: string; day: number },
  now: number,
): JobSchedule | null | string {
  if (form.when === 'now') return null;
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(form.time)) return 'Choose a time.';
  if (form.when === 'once') {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(form.date)) return 'Choose a day.';
    const at = new Date(`${form.date}T${form.time}`).getTime();
    if (!Number.isFinite(at)) return 'Choose a day.';
    if (at <= now) return 'That time has already passed.';
    return { kind: 'once', at };
  }
  if (form.when === 'weekly') return { kind: 'weekly', day: form.day, time: form.time };
  return { kind: form.when, time: form.time };
}

export type JobEvent = { job: Job; title: string; body: string };

/** What a task's notification opens: that task in Tasks (views/focus.ts). */
export const jobTarget = (job: Pick<Job, 'id'>) => ({ view: 'tasks' as const, id: job.id });

/**
 * What changed since the last read that he should hear about: a run finished, failed, needs his click, or a task was
 * proposed. The first read only learns where things are.
 */
export function jobEvents(before: ReadonlyMap<string, string> | null, jobs: readonly Job[]): JobEvent[] {
  if (!before) return [];
  const events: JobEvent[] = [];
  for (const job of jobs) {
    const was = before.get(job.id);
    const is = jobSign(job);
    if (was === is) continue;
    const short = (text: string | null) => (text ? (text.length > 160 ? `${text.slice(0, 159)}…` : text) : '');
    // A run that ended since the last read, however quickly: its run differs from the one seen before
    const runEnded = Boolean(job.lastRun) && runOf(was) !== runOf(is);
    if (waitsForClick(job)) events.push({ job, title: `Ava needs your click: ${job.title}`, body: short(job.note) });
    else if (job.status === 'proposed' && !was)
      events.push({ job, title: `Ava suggests a task: ${job.title}`, body: 'Open Tasks to start it.' });
    else if (runEnded && job.lastRun?.status === 'done')
      events.push({ job, title: `Ava finished: ${job.title}`, body: short(job.result) });
    // A failed try that will be tried again is not news yet; one that won't be is
    else if (runEnded && job.lastRun?.status === 'failed' && (job.status === 'failed' || lastRunFailed(job)))
      events.push({ job, title: `Ava couldn’t do: ${job.title}`, body: short(job.note) });
  }
  return events;
}

/** A job's state as the events compare it; its last part is the newest run and how it stands. */
export const jobSign = (job: Job) =>
  `${job.status}|${waitsForClick(job) ? 'click' : ''}|${job.updatedAt}|${job.lastRun ? `${job.lastRun.id}:${job.lastRun.status}` : ''}`;

const runOf = (sign: string | undefined) => sign?.split('|')[3] ?? '';

export const signsOf = (jobs: readonly Job[]) => new Map(jobs.map(job => [job.id, jobSign(job)]));

export function runLine(run: JobRun): string {
  const when = new Date(run.startedAt).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' });
  const label = {
    running: 'Running',
    done: 'Done',
    failed: 'Failed',
    stopped: 'Stopped',
    interrupted: 'Interrupted',
  }[run.status];
  return `${label} · ${when}`;
}

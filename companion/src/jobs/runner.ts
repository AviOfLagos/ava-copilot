import { JOB_INSTRUCTIONS_MAX, JOB_TITLE_MAX, WATCH_CHECKS_MAX } from '@protocol';
import type { FailureKind, Job, JobSchedule, JobWatch } from '@protocol';
import { fail } from '../errors';
import type { Logger } from '../log';
import type { AgentTurn } from '../assistant/loop';
import { nextRun, scheduleWords } from './schedule';
import { conversationOf, JOBS_MAX } from './store';
import type { JobOrigin, JobStore } from './store';

/**
 * Ava's jobs on Ava Brain's clock (docs/desktop-tasks-browser.md, part 2). Each run is one unattended turn of her
 * loop (`Assistant.runAgent`): it may read and use her own tools, and anything that sends waits for his click (the
 * browser's panel; her own sending tools are off in unattended turns). It uses his browser only when he set "Use your
 * browser" to Always: a run nobody started works in his own tabs, where he sees and hears it (permissions/gate.ts). A failure that may pass (the model
 * unreachable, the browser away, a timeout) is tried again after 1, 5 and 15 minutes, then the job fails with why.
 */

export const JOB_TICK_MS = 15_000;
export const JOB_CONCURRENCY = 2;
export const JOB_STEPS = 20;
export const JOB_BACKOFF_MS = [60_000, 5 * 60_000, 15 * 60_000];

export type JobEvent = 'done' | 'failed' | 'waiting';

// A watch's check ends its answer with one of these lines (#434)
export const WATCH_FOUND = 'WATCH: FOUND';
export const WATCH_NOT_YET = 'WATCH: NOT YET';
const FOUND_LINE = /^\s*WATCH:\s*FOUND\s*$/i;
const MARK_LINE = /^\s*WATCH:\s*(FOUND|NOT YET)\s*$/gim;

/** What one check of a watch is told to do: look, change nothing, and say whether it happened. */
export function watchInstructions(lookFor: string): string {
  return [
    `Check whether this has happened yet: ${lookFor}`,
    'Only look: read pages, your notes and connected services. Send, post, change or buy nothing, and start nothing.',
    'Say in one or two short lines what you found.',
    `Then end with a line that says exactly "${WATCH_FOUND}" if it has happened, or "${WATCH_NOT_YET}" if not or if you could not tell.`,
  ].join('\n');
}

/**
 * Whether a check's answer says it happened (only its own last line counts, not a line quoted from a page), and the
 * answer without its marker line.
 */
export function watchVerdict(answer: string): { found: boolean; said: string } {
  const last = answer.trim().split('\n').at(-1) ?? '';
  return { found: FOUND_LINE.test(last), said: answer.replace(MARK_LINE, '').trim() };
}

/** What happens after a check: found, out of time, paused at the cap, or the next check's time. */
export function afterCheck(
  watch: JobWatch,
  found: boolean,
  now: number,
): { end: 'found' | 'limit' } | { pause: true; nextAt: number } | { nextAt: number } {
  if (found) return { end: 'found' };
  const nextAt = now + watch.everyMinutes * 60_000;
  if (nextAt > watch.until) return { end: 'limit' };
  if (watch.checks >= WATCH_CHECKS_MAX) return { pause: true, nextAt };
  return { nextAt };
}

export interface JobRunnerDeps {
  store: JobStore;
  assistant: { ready(): boolean; runAgent(turn: AgentTurn): Promise<string> };
  // Whether a run's conversation asked for the browser while it was away (it waits for Brave, and tries again)
  browserNeeded: (conversation: string) => boolean;
  // A failed run in plain words, and whether only his fix helps (his model setting), so trying again is pointless
  plainError: (error: unknown) => string;
  needsFix: (error: unknown) => boolean;
  // What kind of failure it was (#175): only one that passes by itself is tried again soon. Without it, every failure
  // but his fix is tried again, as before classes were kept
  classify?: (error: unknown) => { kind: FailureKind; temporary: boolean };
  // Said where the job came from (WhatsApp tells him there); the app shows its own notifications
  tell?: (job: Job, event: JobEvent, text: string) => void;
  // Ticks the board task a one-off job was given from, the way his own checkbox does
  closeTask?: (taskId: string, at: number) => void;
  // A watch's news for its chat (#434): found, out of time, or paused. Read there in a turn of its own
  watchReport?: (job: Job, text: string) => void;
  log: Logger;
  now?: () => number;
  timeZone?: string;
}

/** One tool call of a run, in his words, for its log. */
export function stepLine(tool: string, input: unknown): string {
  const field = (name: string) => {
    const value = (input as Record<string, unknown> | null)?.[name];
    return typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, 200) : '';
  };
  switch (tool) {
    case 'use_browser':
      return `Used your browser: ${field('task')}`;
    case 'read_web_page':
      return `Read a web page: ${field('url')}`;
    case 'search_knowledge':
      return `Searched your knowledge: ${field('query')}`;
    case 'recall':
      return 'Looked in her notes';
    case 'remember':
      return 'Kept a note';
    case 'use_connector':
      return `Used ${field('connector') || 'a connection'}: ${field('tool')}`;
    case 'current_time':
      return 'Checked the time';
    default:
      return `Used ${tool.replace(/_/g, ' ')}`;
  }
}

export class JobRunner {
  private readonly now: () => number;
  private readonly timeZone: string;
  private readonly running = new Map<string, { controller: AbortController; byHim: boolean }>();
  private timer: NodeJS.Timeout | null = null;
  private stopped = false;
  private readonly inFlight = new Set<Promise<void>>();

  constructor(private readonly deps: JobRunnerDeps) {
    this.now = deps.now ?? Date.now;
    this.timeZone = deps.timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
  }

  start(): void {
    this.deps.store.endInterrupted(this.now());
    this.timer = setInterval(() => this.tick(), JOB_TICK_MS);
    this.timer.unref?.();
    this.tick();
  }

  async stop(): Promise<void> {
    this.stopped = true;
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    for (const item of this.running.values()) item.controller.abort();
    await Promise.allSettled([...this.inFlight]);
  }

  /** Runs still going (tests). */
  settled(): Promise<unknown> {
    return Promise.allSettled([...this.inFlight]);
  }

  /** Runs going now (#434). */
  workingCount(): number {
    return this.running.size;
  }

  ready(): boolean {
    return this.deps.assistant.ready();
  }

  /** A new job. A proposed one waits for his Start; any other runs now or at its schedule. */
  create(input: {
    title: string;
    instructions: string;
    schedule: JobSchedule | null;
    origin: JobOrigin;
    proposed: boolean;
    taskId?: string | null;
  }): Job {
    if (this.deps.store.count() >= JOBS_MAX) fail('invalid', 'Ava has too many tasks; delete some done ones first.');
    const now = this.now();
    const nextAt = input.schedule ? nextRun(input.schedule, now, this.timeZone) : now;
    if (input.schedule && nextAt === null) fail('invalid', 'That time has already passed.');
    const job = this.deps.store.add({
      title: input.title.trim().slice(0, JOB_TITLE_MAX),
      instructions: input.instructions.trim().slice(0, JOB_INSTRUCTIONS_MAX),
      origin: input.origin,
      status: input.proposed ? 'proposed' : 'queued',
      schedule: input.schedule,
      nextAt: input.proposed ? null : nextAt,
      taskId: input.taskId ?? null,
      note: input.proposed ? 'Proposed from something Ava read: it starts only when you press Start.' : null,
      at: now,
    });
    if (!input.proposed) this.tick();
    return job;
  }

  /**
   * "Keep watching" on a chat (#434): checks now, then every few minutes, until it happens or his time runs out. One
   * watch per chat: a new one replaces the old.
   */
  watch(input: { chatId: string; lookFor: string; everyMinutes: number; forHours: number }): Job {
    const old = this.deps.store.watching(input.chatId);
    if (old) this.command(old.id, 'delete');
    if (this.deps.store.count() >= JOBS_MAX) fail('invalid', 'Ava has too many tasks; delete some done ones first.');
    const now = this.now();
    const lookFor = input.lookFor.replace(/\s+/g, ' ').trim();
    const job = this.deps.store.add({
      title: `Watching: ${lookFor}`.slice(0, JOB_TITLE_MAX),
      instructions: watchInstructions(lookFor).slice(0, JOB_INSTRUCTIONS_MAX),
      origin: 'chat',
      status: 'queued',
      schedule: null,
      nextAt: now,
      watch: {
        chatId: input.chatId,
        lookFor,
        everyMinutes: input.everyMinutes,
        until: now + Math.min(input.forHours, 7 * 24) * 60 * 60_000,
        checks: 0,
      },
      at: now,
    });
    this.tick();
    return job;
  }

  /** His click on a job in the app. */
  command(id: string, command: 'start' | 'run' | 'stop' | 'retry' | 'pause' | 'resume' | 'delete'): Job | null {
    const { store } = this.deps;
    const job = store.get(id);
    if (!job) fail('not_found', 'That task is gone.');
    const now = this.now();
    const going = this.running.get(id);
    switch (command) {
      case 'start': {
        if (job.status !== 'proposed') return job;
        const nextAt = job.schedule ? nextRun(job.schedule, now, this.timeZone) : now;
        const started = store.update(id, { status: 'queued', nextAt: nextAt ?? now, note: null }, now);
        this.tick();
        return started;
      }
      case 'run':
      case 'retry': {
        // A paused schedule is resumed first: the app offers no "Run now" while paused
        if (going || job.status === 'proposed' || job.paused) return job;
        const queued = store.update(id, { status: 'queued', nextAt: now, attempts: 0, note: null }, now);
        this.tick();
        return queued;
      }
      case 'stop':
        if (going) {
          going.byHim = true;
          going.controller.abort();
          return store.get(id);
        }
        return store.update(id, { status: 'stopped', nextAt: null, note: 'You stopped it.' }, now);
      case 'pause':
        return store.update(id, { paused: true }, now);
      case 'resume': {
        // A time missed while paused is skipped, not run late
        const nextAt =
          job.status === 'queued' && job.schedule && (job.nextAt ?? 0) < now
            ? nextRun(job.schedule, now, this.timeZone)
            : job.nextAt;
        // A watch paused at its cap starts counting again from his Resume
        const resumed = store.update(
          id,
          {
            paused: false,
            nextAt,
            ...(job.watch && job.paused ? { watch: { ...job.watch, checks: 0 }, note: null } : {}),
          },
          now,
        );
        this.tick();
        return resumed;
      }
      case 'delete':
        if (going) {
          going.byHim = true;
          going.controller.abort();
        }
        store.remove(id);
        return null;
    }
  }

  /** A run's browser task waits for his click: the job says so until the run goes on. */
  waiting(jobId: string, what: string): void {
    const job = this.deps.store.get(jobId);
    if (!job || job.status !== 'running') return;
    this.deps.store.update(jobId, { note: `Waiting for your click in Brave: ${what}` }, this.now());
    this.deps.tell?.(job, 'waiting', `Ava's task "${job.title}" waits for your click in Brave: ${what}`);
  }

  private tick(): void {
    if (this.stopped || !this.deps.assistant.ready()) return;
    for (const job of this.deps.store.due(this.now())) {
      if (this.running.size >= JOB_CONCURRENCY) return;
      if (this.running.has(job.id)) continue;
      const run = this.run(job).finally(() => this.inFlight.delete(run));
      this.inFlight.add(run);
    }
  }

  private async run(job: Job): Promise<void> {
    const { store } = this.deps;
    const controller = new AbortController();
    const entry = { controller, byHim: false };
    this.running.set(job.id, entry);
    const conversation = conversationOf(job.id);
    store.update(job.id, { status: 'running', note: null }, this.now());
    const runId = store.startRun(job.id, this.now());
    try {
      const answer = await this.deps.assistant.runAgent({
        conversation,
        name: 'Ava, doing one of his tasks',
        instructions: job.instructions || job.title,
        occasion: `His task "${job.title}" (${job.schedule ? scheduleWords(job.schedule, this.timeZone) : 'asked for now'})`,
        steps: JOB_STEPS,
        signal: controller.signal,
        onStep: calls => {
          for (const call of calls) store.logRun(runId, stepLine(call.toolName, call.input));
        },
      });
      if (controller.signal.aborted) throw new Error('stopped');
      if (this.deps.browserNeeded(conversation)) {
        this.failed(job, runId, 'Brave wasn’t connected, so the browser part could not be done.', true, answer);
        return;
      }
      if (job.watch) {
        this.checked(job, job.watch, runId, answer);
        return;
      }
      store.endRun(runId, { status: 'done', result: answer, at: this.now() });
      const next =
        job.schedule && job.schedule.kind !== 'once' ? nextRun(job.schedule, this.now(), this.timeZone) : null;
      const done = store.update(
        job.id,
        next !== null
          ? { status: 'queued', nextAt: next, attempts: 0, note: null, result: answer }
          : { status: 'done', nextAt: null, attempts: 0, note: null, result: answer },
        this.now(),
      );
      if (done) this.deps.tell?.(done, 'done', `Ava finished "${job.title}": ${answer}`);
      // Only its first finish: a task he reopened after that is his to tick again
      const firstDone = store.runs(job.id).filter(run => run.status === 'done').length === 1;
      if (done?.status === 'done' && done.taskId && firstDone) this.closeTask(done);
    } catch (error) {
      if (entry.byHim) {
        store.endRun(runId, { status: 'stopped', error: 'You stopped it.', at: this.now() });
        // His Stop ends a watch; a schedule goes on
        const next =
          !job.watch && job.schedule && job.schedule.kind !== 'once'
            ? nextRun(job.schedule, this.now(), this.timeZone)
            : null;
        store.update(
          job.id,
          next !== null
            ? { status: 'queued', nextAt: next, note: 'You stopped the last run; the next one is on schedule.' }
            : { status: 'stopped', nextAt: null, note: 'You stopped it.' },
          this.now(),
        );
        return;
      }
      if (this.stopped) return;
      const failure = this.deps.classify?.(error);
      const mayPass = failure ? failure.temporary : !this.deps.needsFix(error);
      this.failed(job, runId, this.deps.plainError(error), mayPass, undefined, failure?.kind ?? null);
    } finally {
      this.running.delete(job.id);
    }
  }

  /** One check of a watch ended: it found it, ran out of time, paused at the cap, or checks again later. */
  private checked(job: Job, watch: JobWatch, runId: number, answer: string): void {
    const { store } = this.deps;
    const now = this.now();
    const { found, said } = watchVerdict(answer);
    store.endRun(runId, { status: 'done', result: said, at: now });
    const counted = { ...watch, checks: watch.checks + 1 };
    const next = afterCheck(counted, found, now);
    if ('end' in next) {
      const note = next.end === 'found' ? 'Found it.' : 'Stopped watching: the time you gave ran out.';
      const ended = store.update(
        job.id,
        { status: 'done', nextAt: null, attempts: 0, note, result: said, watch: counted },
        now,
      );
      if (ended)
        this.report(
          ended,
          next.end === 'found'
            ? `The watch found it: ${watch.lookFor}\n${said}`
            : `The watch ended without finding it (the time he gave ran out): ${watch.lookFor}\nLast check: ${said}`,
        );
      return;
    }
    if ('pause' in next) {
      const paused = store.update(
        job.id,
        {
          status: 'queued',
          paused: true,
          nextAt: next.nextAt,
          attempts: 0,
          note: `Paused after ${WATCH_CHECKS_MAX} checks, so the cost does not run on. Resume to keep watching.`,
          result: said,
          watch: counted,
        },
        now,
      );
      if (paused)
        this.report(
          paused,
          `The watch paused after ${WATCH_CHECKS_MAX} checks without finding it, so the cost does not run on. He can press Resume in Tasks to keep watching: ${watch.lookFor}\nLast check: ${said}`,
        );
      return;
    }
    store.update(
      job.id,
      { status: 'queued', nextAt: next.nextAt, attempts: 0, note: null, result: said, watch: counted },
      now,
    );
  }

  private report(job: Job, text: string): void {
    try {
      this.deps.watchReport?.(job, text);
    } catch (error) {
      this.deps.log.warn(`job ${job.id}: its watch report did not reach the chat (${(error as Error).message})`);
    }
  }

  private closeTask(job: Job): void {
    try {
      this.deps.closeTask?.(job.taskId!, this.now());
    } catch (error) {
      // A task he deleted or already ticked: the job's result still stands
      this.deps.log.warn(`job ${job.id}: its board task was not ticked (${(error as Error).message})`);
    }
  }

  private failed(
    job: Job,
    runId: number,
    why: string,
    mayPass: boolean,
    answer?: string,
    failure: FailureKind | null = null,
  ): void {
    const { store } = this.deps;
    const now = this.now();
    store.endRun(runId, { status: 'failed', error: why, result: answer ?? null, failure, at: now });
    const attempts = job.attempts + 1;
    if (job.watch) {
      this.watchFailed(job, job.watch, why, mayPass && attempts <= JOB_BACKOFF_MS.length ? attempts : null);
      return;
    }
    if (mayPass && attempts <= JOB_BACKOFF_MS.length) {
      const nextAt = now + JOB_BACKOFF_MS[attempts - 1];
      const when = new Date(nextAt).toLocaleTimeString('en-GB', { timeZone: this.timeZone, timeStyle: 'short' });
      store.update(job.id, { status: 'queued', nextAt, attempts, note: `${why} Trying again at ${when}.` }, now);
      return;
    }
    // A repeating job keeps its schedule: this run failed, the next one may not
    const next = job.schedule && job.schedule.kind !== 'once' ? nextRun(job.schedule, now, this.timeZone) : null;
    const failed = store.update(
      job.id,
      next !== null
        ? { status: 'queued', nextAt: next, attempts: 0, note: `The last run failed: ${why}` }
        : { status: 'failed', nextAt: null, attempts, note: why },
      now,
    );
    if (failed) this.deps.tell?.(failed, 'failed', `Ava could not do "${job.title}": ${why}`);
  }

  /**
   * A watch's check failed (#434). Every run costs, so each one counts toward the cap, a try again never comes later
   * than its next check, and nothing runs past the time he gave.
   */
  private watchFailed(job: Job, watch: JobWatch, why: string, retryAttempt: number | null): void {
    const { store } = this.deps;
    const now = this.now();
    const counted = { ...watch, checks: watch.checks + 1 };
    const regular = now + watch.everyMinutes * 60_000;
    const nextAt = retryAttempt !== null ? Math.min(now + JOB_BACKOFF_MS[retryAttempt - 1], regular) : regular;
    if (nextAt > watch.until) {
      const ended = store.update(
        job.id,
        { status: 'failed', nextAt: null, attempts: 0, note: why, watch: counted },
        now,
      );
      if (ended) {
        this.deps.tell?.(ended, 'failed', `Ava could not do "${job.title}": ${why}`);
        this.report(ended, `The watch stopped: its last check failed (${why}): ${watch.lookFor}`);
      }
      return;
    }
    if (counted.checks >= WATCH_CHECKS_MAX) {
      const paused = store.update(
        job.id,
        {
          status: 'queued',
          paused: true,
          nextAt,
          attempts: 0,
          note: `Paused after ${WATCH_CHECKS_MAX} checks, so the cost does not run on. Resume to keep watching.`,
          watch: counted,
        },
        now,
      );
      if (paused)
        this.report(
          paused,
          `The watch paused after ${WATCH_CHECKS_MAX} checks (the last one failed: ${why}), so the cost does not run on. He can press Resume in Tasks to keep watching: ${watch.lookFor}`,
        );
      return;
    }
    store.update(
      job.id,
      {
        status: 'queued',
        nextAt,
        attempts: retryAttempt ?? 0,
        note: `The last check failed: ${why}`,
        watch: counted,
      },
      now,
    );
  }
}

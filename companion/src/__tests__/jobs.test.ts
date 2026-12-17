import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import type { AgentTurn } from '../assistant/loop';
import { localTime } from '../assistant/tools';
import { classifyFailure } from '../assistant/failure';
import { memoryLogger } from '../log';
import { WATCH_CHECKS_MAX } from '@protocol';
import {
  afterCheck,
  JOB_BACKOFF_MS,
  JobRunner,
  stepLine,
  watchVerdict,
  WATCH_FOUND,
  WATCH_NOT_YET,
} from '../jobs/runner';
import { nextRun, scheduleWords } from '../jobs/schedule';
import { conversationOf, jobIdOf, JobStore } from '../jobs/store';

const TZ = 'Europe/London';
let runners: JobRunner[] = [];
afterEach(async () => {
  await Promise.all(runners.map(runner => runner.stop()));
  runners = [];
});

function setup(
  answer: (turn: AgentTurn) => Promise<string>,
  options: {
    needed?: () => boolean;
    closeTask?: (taskId: string) => void;
    db?: DatabaseSync;
    classify?: typeof classifyFailure;
  } = {},
) {
  let now = Date.UTC(2026, 11, 3, 8, 0);
  const store = new JobStore(options.db ?? new DatabaseSync(':memory:'));
  const closed: string[] = [];
  const told: string[] = [];
  const turns: AgentTurn[] = [];
  const reported: string[] = [];
  const runner = new JobRunner({
    store,
    assistant: {
      ready: () => true,
      // As the real loop: a stop ends the turn
      runAgent: turn => {
        turns.push(turn);
        return Promise.race([
          answer(turn),
          new Promise<string>((_resolve, reject) =>
            turn.signal?.addEventListener('abort', () => reject(new Error('aborted')), { once: true }),
          ),
        ]);
      },
    },
    browserNeeded: options.needed ?? (() => false),
    plainError: error => (error as Error).message,
    needsFix: error => (error as Error).message === 'no model',
    classify: options.classify,
    tell: (_job, event, text) => told.push(`${event}: ${text}`),
    closeTask: taskId => {
      options.closeTask?.(taskId);
      closed.push(taskId);
    },
    watchReport: (_job, text) => reported.push(text),
    log: memoryLogger(),
    now: () => now,
    timeZone: TZ,
  });
  runners.push(runner);
  return { runner, store, told, turns, closed, reported, tick: (ms: number) => (now += ms), at: () => now };
}

describe('Ava’s jobs', () => {
  it('runs a job now as an unattended turn, logs its steps and keeps its result', async () => {
    const test = setup(async turn => {
      turn.onStep?.([{ toolName: 'use_browser', input: { task: 'Read the weather' } }]);
      return 'Sunny all day.';
    });
    const job = test.runner.create({
      title: 'Check the weather',
      instructions: '',
      schedule: null,
      origin: 'app',
      proposed: false,
    });
    await test.runner.settled();
    expect(test.turns[0]).toMatchObject({ conversation: conversationOf(job.id), instructions: 'Check the weather' });
    const done = test.store.get(job.id)!;
    expect(done).toMatchObject({ status: 'done', result: 'Sunny all day.', nextAt: null, lastRun: { status: 'done' } });
    expect(test.store.runs(job.id)[0]).toMatchObject({ status: 'done', log: ['Used your browser: Read the weather'] });
    expect(test.told).toEqual(['done: Ava finished "Check the weather": Sunny all day.']);
  });

  it('only proposes a job made from outside words, until his Start', async () => {
    const test = setup(async () => 'ok');
    const job = test.runner.create({
      title: 'Do what the page said',
      instructions: '',
      schedule: null,
      origin: 'chat',
      proposed: true,
    });
    await test.runner.settled();
    expect(test.turns).toHaveLength(0);
    expect(test.store.get(job.id)?.status).toBe('proposed');
    // Run now does not start a proposal: only Start does
    test.runner.command(job.id, 'run');
    expect(test.store.get(job.id)?.status).toBe('proposed');
    test.runner.command(job.id, 'start');
    await test.runner.settled();
    expect(test.store.get(job.id)?.status).toBe('done');
  });

  it('tries a failure that may pass again after 1, 5 and 15 minutes, then fails with why', async () => {
    const test = setup(async () => {
      throw new Error('The model did not answer.');
    });
    const job = test.runner.create({
      title: 'Read the news',
      instructions: '',
      schedule: null,
      origin: 'app',
      proposed: false,
    });
    await test.runner.settled();
    for (let i = 0; i < JOB_BACKOFF_MS.length; i++) {
      const waiting = test.store.get(job.id)!;
      expect(waiting).toMatchObject({ status: 'queued', attempts: i + 1 });
      expect(waiting.nextAt).toBe(test.at() + JOB_BACKOFF_MS[i]);
      test.tick(JOB_BACKOFF_MS[i]);
      test.runner.command(job.id, 'resume');
      await test.runner.settled();
    }
    expect(test.store.get(job.id)).toMatchObject({ status: 'failed', note: 'The model did not answer.' });
    expect(test.told.at(-1)).toMatch(/^failed: /);
    expect(test.store.runs(job.id)).toHaveLength(4);
  });

  it('does not try again what only his fix helps', async () => {
    const test = setup(async () => {
      throw new Error('no model');
    });
    const job = test.runner.create({
      title: 'Anything',
      instructions: '',
      schedule: null,
      origin: 'app',
      proposed: false,
    });
    await test.runner.settled();
    expect(test.store.get(job.id)?.status).toBe('failed');
  });

  it('fails at once on a failure that will not pass by itself, and keeps its class on the run (#175)', async () => {
    const outOfCredit = Object.assign(new Error('quota'), {
      name: 'AI_APICallError',
      statusCode: 429,
      data: { error: { code: 'insufficient_quota' } },
    });
    const test = setup(
      async () => {
        throw outOfCredit;
      },
      { classify: classifyFailure },
    );
    const job = test.runner.create({ title: 'Read', instructions: '', schedule: null, origin: 'app', proposed: false });
    await test.runner.settled();
    expect(test.store.get(job.id)).toMatchObject({ status: 'failed', attempts: 1 });
    expect(test.store.runs(job.id)[0]).toMatchObject({ status: 'failed', failure: 'quota' });
    // A bug nobody classed is not "temporary" either
    const buggy = setup(
      async () => {
        throw new Error('x is not a function');
      },
      { classify: classifyFailure },
    );
    const other = buggy.runner.create({
      title: 'Read',
      instructions: '',
      schedule: null,
      origin: 'app',
      proposed: false,
    });
    await buggy.runner.settled();
    expect(buggy.store.get(other.id)?.status).toBe('failed');
    expect(buggy.store.runs(other.id)[0].failure).toBe('unknown');
  });

  it('tries a busy provider again later, with the class on the run (#175)', async () => {
    const test = setup(
      async () => {
        throw Object.assign(new Error('busy'), { name: 'AI_APICallError', statusCode: 529 });
      },
      { classify: classifyFailure },
    );
    const job = test.runner.create({ title: 'Read', instructions: '', schedule: null, origin: 'app', proposed: false });
    await test.runner.settled();
    expect(test.store.get(job.id)).toMatchObject({ status: 'queued', attempts: 1 });
    expect(test.store.runs(job.id)[0].failure).toBe('busy');
  });

  it('waits for Brave when the run found it away', async () => {
    const test = setup(async () => 'Brave is not connected.', { needed: () => true });
    const job = test.runner.create({
      title: 'Read my inbox',
      instructions: '',
      schedule: null,
      origin: 'app',
      proposed: false,
    });
    await test.runner.settled();
    expect(test.store.get(job.id)).toMatchObject({ status: 'queued', attempts: 1 });
    expect(test.store.get(job.id)?.note).toMatch(/Brave wasn’t connected/);
  });

  it('keeps a repeating job on its schedule after a run, and stops it on his Stop', async () => {
    let release: (value: string) => void = () => undefined;
    const test = setup(() => new Promise(resolve => (release = resolve)));
    const job = test.runner.create({
      title: 'Morning check',
      instructions: '',
      schedule: { kind: 'daily', time: '09:00' },
      origin: 'app',
      proposed: false,
    });
    expect(job.nextAt).toBe(Date.UTC(2026, 11, 3, 9, 0));
    test.runner.command(job.id, 'run');
    expect(test.store.get(job.id)?.status).toBe('running');
    release('All fine.');
    await test.runner.settled();
    expect(test.store.get(job.id)).toMatchObject({ status: 'queued', result: 'All fine.' });
    test.runner.command(job.id, 'run');
    test.runner.command(job.id, 'stop');
    await test.runner.settled();
    expect(test.store.runs(job.id)[0].status).toBe('stopped');
    expect(test.store.get(job.id)).toMatchObject({ status: 'queued', note: expect.stringMatching(/You stopped/) });
  });

  it('marks a run cut off by a restart as interrupted and runs it again', () => {
    const store = new JobStore(new DatabaseSync(':memory:'));
    const job = store.add({
      title: 'x',
      instructions: '',
      origin: 'app',
      status: 'queued',
      schedule: null,
      nextAt: 1,
      at: 1,
    });
    store.update(job.id, { status: 'running' }, 1);
    const run = store.startRun(job.id, 1);
    expect(store.endInterrupted(5)).toEqual([job.id]);
    expect(store.runs(job.id).find(item => item.id === run)?.status).toBe('interrupted');
    expect(store.get(job.id)).toMatchObject({ status: 'queued', nextAt: 5 });
  });

  it('pauses and resumes a schedule, skipping a time missed while paused', async () => {
    const test = setup(async () => 'ok');
    const job = test.runner.create({
      title: 'Weekly',
      instructions: '',
      schedule: { kind: 'weekly', day: 1, time: '10:00' },
      origin: 'app',
      proposed: false,
    });
    test.runner.command(job.id, 'pause');
    // Run now waits for the schedule to be resumed
    test.runner.command(job.id, 'run');
    expect(test.store.get(job.id)!.paused).toBe(true);
    expect(test.store.get(job.id)!.lastRun).toBeNull();
    test.tick(8 * 86_400_000);
    test.runner.command(job.id, 'resume');
    expect(test.store.get(job.id)!.nextAt!).toBeGreaterThan(test.at());
    test.runner.command(job.id, 'delete');
    expect(test.store.get(job.id)).toBeNull();
  });
});

describe('a job given from his task list', () => {
  const give = (test: ReturnType<typeof setup>, schedule: Parameters<JobRunner['create']>[0]['schedule'] = null) =>
    test.runner.create({
      title: 'Book the venue',
      instructions: '',
      schedule,
      origin: 'app',
      proposed: false,
      taskId: 'task-1',
    });

  it('ticks that task when a one-off job finishes, and not when it fails', async () => {
    const done = setup(async () => 'Booked.');
    const job = give(done);
    await done.runner.settled();
    expect(done.store.get(job.id)).toMatchObject({ status: 'done', taskId: 'task-1' });
    expect(done.closed).toEqual(['task-1']);
    // Run again after he reopened it: not ticked a second time
    done.runner.command(job.id, 'run');
    await done.runner.settled();
    expect(done.store.runs(job.id).filter(run => run.status === 'done')).toHaveLength(2);
    expect(done.closed).toEqual(['task-1']);

    const failing = setup(async () => {
      throw new Error('no model');
    });
    give(failing);
    await failing.runner.settled();
    expect(failing.closed).toEqual([]);
  });

  it('never ticks it from a repeating job, and a task already gone leaves the result standing', async () => {
    const daily = setup(async () => 'Checked.');
    const job = give(daily, { kind: 'daily', time: '08:00' });
    daily.tick(86_400_000);
    daily.runner.command(job.id, 'run');
    await daily.runner.settled();
    expect(daily.store.get(job.id)!.lastRun?.status).toBe('done');
    expect(daily.closed).toEqual([]);

    const gone = setup(async () => 'Booked.', {
      closeTask: () => {
        throw new Error('That task is gone.');
      },
    });
    const kept = give(gone);
    await gone.runner.settled();
    expect(gone.store.get(kept.id)).toMatchObject({ status: 'done', result: 'Booked.' });
  });

  it('adds the task column to a jobs table made before it', () => {
    const db = new DatabaseSync(':memory:');
    db.exec(`CREATE TABLE ava_jobs (id TEXT PRIMARY KEY, title TEXT NOT NULL, instructions TEXT NOT NULL,
      origin TEXT NOT NULL, status TEXT NOT NULL, schedule TEXT, paused INTEGER NOT NULL DEFAULT 0, next_at INTEGER,
      attempts INTEGER NOT NULL DEFAULT 0, note TEXT, result TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL)`);
    db.exec(`INSERT INTO ava_jobs (id, title, instructions, origin, status, created_at, updated_at)
      VALUES ('job_oldjobaaaa', 'Old', '', 'app', 'done', 1, 1)`);
    const store = new JobStore(db);
    expect(store.get('job_oldjobaaaa')).toMatchObject({ title: 'Old', taskId: null, lastRun: null });
  });

  it('adds the failure column to a runs table made before it, reading old runs as unclassed', () => {
    const db = new DatabaseSync(':memory:');
    db.exec(`CREATE TABLE ava_job_runs (id INTEGER PRIMARY KEY AUTOINCREMENT, job_id TEXT NOT NULL,
      started_at INTEGER NOT NULL, ended_at INTEGER, status TEXT NOT NULL, result TEXT, error TEXT,
      log TEXT NOT NULL DEFAULT '[]')`);
    db.exec(`INSERT INTO ava_job_runs (job_id, started_at, status, error) VALUES ('job_oldjobaaaa', 1, 'failed', 'x')`);
    const store = new JobStore(db);
    expect(store.runs('job_oldjobaaaa')[0]).toMatchObject({ status: 'failed', error: 'x', failure: null });
  });
});

describe('job words and times', () => {
  it('says schedules plainly and finds their next time in his zone', () => {
    expect(scheduleWords({ kind: 'weekdays', time: '09:00' }, TZ)).toBe('every weekday at 09:00');
    expect(scheduleWords({ kind: 'weekly', day: 1, time: '10:30' }, TZ)).toBe('every Monday at 10:30');
    // 3 Dec 2026 is a Thursday
    expect(nextRun({ kind: 'weekdays', time: '09:00' }, Date.UTC(2026, 11, 4, 10, 0), TZ)).toBe(
      Date.UTC(2026, 11, 7, 9, 0),
    );
    expect(nextRun({ kind: 'once', at: 5 }, 10, TZ)).toBeNull();
    expect(localTime('2026-07-01 09:00', TZ)).toBe(Date.UTC(2026, 6, 1, 8, 0));
    expect(localTime('tomorrow', TZ)).toBeNull();
    // Right at a clock change, in a zone either side of UTC
    expect(localTime('2026-03-29 01:30', 'Europe/Berlin')).toBe(Date.UTC(2026, 2, 29, 0, 30));
    expect(localTime('2026-10-25 01:30', 'Europe/Berlin')).toBe(Date.UTC(2026, 9, 24, 23, 30));
    expect(localTime('2026-03-08 05:00', 'America/New_York')).toBe(Date.UTC(2026, 2, 8, 9, 0));
    expect(localTime('2026-11-01 04:00', 'America/New_York')).toBe(Date.UTC(2026, 10, 1, 9, 0));
    expect(jobIdOf(conversationOf('job_abcdefghij'))).toBe('job_abcdefghij');
    expect(jobIdOf('dc_abcdefgh')).toBeUndefined();
    expect(stepLine('read_web_page', { url: 'https://example.com' })).toBe('Read a web page: https://example.com');
  });
});

describe('Keep watching a chat (#434)', () => {
  const CHAT = 'dc_abcdefgh12';
  const MIN = 60_000;

  it('reads only the last line for its verdict, and decides what comes after a check', () => {
    expect(watchVerdict(`It is green now.\n${WATCH_FOUND}`)).toEqual({ found: true, said: 'It is green now.' });
    expect(watchVerdict(`Still red.\n${WATCH_NOT_YET}`)).toEqual({ found: false, said: 'Still red.' });
    // A page that says the words is not her verdict
    expect(watchVerdict(`The page said:\n${WATCH_FOUND}\nStill red.`).found).toBe(false);
    const watch = { chatId: CHAT, lookFor: 'x', everyMinutes: 15, until: 100 * MIN, checks: 1 };
    expect(afterCheck(watch, true, 0)).toEqual({ end: 'found' });
    expect(afterCheck(watch, false, 0)).toEqual({ nextAt: 15 * MIN });
    expect(afterCheck(watch, false, 90 * MIN)).toEqual({ end: 'limit' });
    expect(afterCheck({ ...watch, checks: WATCH_CHECKS_MAX }, false, 0)).toEqual({ pause: true, nextAt: 15 * MIN });
  });

  it('checks now and every few minutes, read-only, and ends when it finds it', async () => {
    let checks = 0;
    const test = setup(async () => (++checks < 3 ? `Still red.\n${WATCH_NOT_YET}` : `Green now.\n${WATCH_FOUND}`));
    const job = test.runner.watch({ chatId: CHAT, lookFor: 'the build turns green', everyMinutes: 15, forHours: 24 });
    expect(job).toMatchObject({ origin: 'chat', title: 'Watching: the build turns green' });
    await test.runner.settled();
    expect(test.turns[0].instructions).toMatch(/Send, post, change or buy nothing/);
    expect(test.store.get(job.id)).toMatchObject({ status: 'queued', nextAt: test.at() + 15 * MIN });
    expect(test.store.watching(CHAT)?.id).toBe(job.id);
    for (let i = 0; i < 2; i++) {
      test.tick(15 * MIN);
      test.runner.command(job.id, 'resume');
      await test.runner.settled();
    }
    expect(test.store.get(job.id)).toMatchObject({ status: 'done', note: 'Found it.', result: 'Green now.' });
    expect(test.store.get(job.id)?.watch?.checks).toBe(3);
    expect(test.store.watching(CHAT)).toBeNull();
    expect(test.reported).toEqual(['The watch found it: the build turns green\nGreen now.']);
  });

  it('ends at the time he gave, and pauses at its cap until he resumes', async () => {
    const test = setup(async () => `Not yet.\n${WATCH_NOT_YET}`);
    const job = test.runner.watch({ chatId: CHAT, lookFor: 'a reply', everyMinutes: 60, forHours: 1 });
    await test.runner.settled();
    test.tick(60 * MIN);
    test.runner.command(job.id, 'resume');
    await test.runner.settled();
    expect(test.store.get(job.id)).toMatchObject({ status: 'done', note: expect.stringMatching(/time you gave/) });
    expect(test.reported.at(-1)).toMatch(/ended without finding it/);

    const capped = setup(async () => `Not yet.\n${WATCH_NOT_YET}`);
    const long = capped.runner.watch({ chatId: CHAT, lookFor: 'a reply', everyMinutes: 5, forHours: 168 });
    await capped.runner.settled();
    capped.store.update(
      long.id,
      { watch: { ...capped.store.get(long.id)!.watch!, checks: WATCH_CHECKS_MAX } },
      capped.at(),
    );
    capped.tick(5 * MIN);
    capped.runner.command(long.id, 'run');
    await capped.runner.settled();
    expect(capped.store.get(long.id)).toMatchObject({ status: 'queued', paused: true });
    expect(capped.reported.at(-1)).toMatch(/paused after/);
    // His Resume counts again from 0
    capped.runner.command(long.id, 'resume');
    expect(capped.store.get(long.id)).toMatchObject({ paused: false, watch: { checks: 0 } });
    capped.tick(5 * MIN);
    capped.runner.command(long.id, 'run');
    await capped.runner.settled();
    expect(capped.store.get(long.id)?.watch?.checks).toBe(1);
  });

  it('survives Ava Brain starting again, and one chat has one watch', async () => {
    const db = new DatabaseSync(':memory:');
    const first = setup(async () => `Not yet.\n${WATCH_NOT_YET}`, { db });
    const job = first.runner.watch({ chatId: CHAT, lookFor: 'a reply', everyMinutes: 30, forHours: 24 });
    await first.runner.settled();
    const again = setup(async () => `Not yet.\n${WATCH_NOT_YET}`, { db });
    expect(again.store.watching(CHAT)).toMatchObject({ id: job.id, status: 'queued' });
    const second = again.runner.watch({ chatId: CHAT, lookFor: 'a call back', everyMinutes: 30, forHours: 24 });
    await again.runner.settled();
    expect(again.store.get(job.id)).toBeNull();
    expect(again.store.watching(CHAT)?.id).toBe(second.id);
  });
});

describe('A watch whose checks fail (#434)', () => {
  const CHAT = 'dc_abcdefgh12';

  it('counts every failed run toward the cap, and never tries again past its limit', async () => {
    const test = setup(async () => {
      throw new Error('The model did not answer.');
    });
    const job = test.runner.watch({ chatId: CHAT, lookFor: 'a reply', everyMinutes: 5, forHours: 168 });
    await test.runner.settled();
    // A try again, no later than the next check, and counted
    expect(test.store.get(job.id)).toMatchObject({ status: 'queued', nextAt: test.at() + JOB_BACKOFF_MS[0] });
    expect(test.store.get(job.id)?.watch?.checks).toBe(1);
    test.store.update(
      job.id,
      { watch: { ...test.store.get(job.id)!.watch!, checks: WATCH_CHECKS_MAX - 1 } },
      test.at(),
    );
    test.tick(JOB_BACKOFF_MS[0]);
    test.runner.command(job.id, 'run');
    await test.runner.settled();
    expect(test.store.get(job.id)).toMatchObject({ status: 'queued', paused: true });
    expect(test.reported.at(-1)).toMatch(/paused after/);

    const short = setup(async () => {
      throw new Error('The model did not answer.');
    });
    const hour = short.runner.watch({ chatId: CHAT, lookFor: 'a reply', everyMinutes: 60, forHours: 1 });
    await short.runner.settled();
    // The next check would fall after the hour: it ends, and says so in the chat
    expect(short.store.get(hour.id)).toMatchObject({ status: 'queued' });
    short.tick(59.5 * 60_000);
    short.runner.command(hour.id, 'run');
    await short.runner.settled();
    expect(short.store.get(hour.id)).toMatchObject({ status: 'failed', nextAt: null });
    expect(short.reported.at(-1)).toMatch(/watch stopped/);
  });
});

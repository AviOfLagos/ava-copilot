import { describe, expect, it } from 'vitest';
import type { Job } from '@protocol';
import {
  jobChip,
  jobEvents,
  jobsNeedingHim,
  nextLine,
  scheduleFrom,
  scheduleLine,
  signsOf,
  sortJobs,
} from '../views/tasks/jobs-text';

const job = (over: Partial<Job> = {}): Job => ({
  id: 'job_abcdefghij',
  title: 'Check the inbox',
  instructions: '',
  origin: 'app',
  status: 'queued',
  schedule: null,
  paused: false,
  nextAt: null,
  attempts: 0,
  note: null,
  result: null,
  createdAt: 1,
  updatedAt: 1,
  conversation: 'job:job_abcdefghij',
  lastRun: null,
  taskId: null,
  watch: null,
  ...over,
});

describe('Ava is doing: words', () => {
  it('names where a job is, with amber only for what waits on him', () => {
    expect(jobChip(job({ status: 'running' }))).toEqual({ label: 'Working', tone: 'live' });
    expect(jobChip(job({ status: 'running', note: 'Waiting for your click in Brave: send' })).tone).toBe('hold');
    expect(jobChip(job({ status: 'proposed' })).tone).toBe('hold');
    expect(jobChip(job({ attempts: 2 })).label).toBe('Trying again');
    expect(jobChip(job({ paused: true })).label).toBe('Paused');
    expect(jobChip(job({ status: 'failed' })).tone).toBe('error');
  });

  it('says schedules and the next run plainly', () => {
    expect(scheduleLine({ kind: 'weekly', day: 1, time: '09:00' })).toBe('Every Monday at 09:00');
    expect(scheduleLine(null)).toBe('Once, now');
    const now = new Date(2026, 11, 3, 8, 0).getTime();
    expect(nextLine(job({ nextAt: new Date(2026, 11, 3, 9, 0).getTime() }), now)).toBe('Next: today 09:00');
    expect(nextLine(job({ nextAt: now - 1 }), now)).toBe('Next: any moment');
    expect(nextLine(job({ status: 'done', nextAt: now + 1 }), now)).toBeNull();
  });

  it('turns the form into a schedule, or says what is missing', () => {
    const now = new Date(2026, 11, 3, 8, 0).getTime();
    expect(scheduleFrom({ when: 'now', date: '', time: '', day: 1 }, now)).toBeNull();
    expect(scheduleFrom({ when: 'weekdays', date: '', time: '07:30', day: 1 }, now)).toEqual({
      kind: 'weekdays',
      time: '07:30',
    });
    expect(scheduleFrom({ when: 'weekly', date: '', time: '10:00', day: 5 }, now)).toEqual({
      kind: 'weekly',
      day: 5,
      time: '10:00',
    });
    expect(scheduleFrom({ when: 'once', date: '2026-12-02', time: '09:00', day: 1 }, now)).toBe(
      'That time has already passed.',
    );
    expect(scheduleFrom({ when: 'once', date: '2026-12-04', time: '09:00', day: 1 }, now)).toEqual({
      kind: 'once',
      at: new Date(2026, 11, 4, 9, 0).getTime(),
    });
    expect(scheduleFrom({ when: 'daily', date: '', time: '', day: 1 }, now)).toBe('Choose a time.');
  });

  it('tells him once when a run finishes, fails or needs him, never on the first read', () => {
    const running = job({ status: 'running', updatedAt: 2, lastRun: { id: 1, status: 'running' } });
    expect(jobEvents(null, [running])).toEqual([]);
    const before = signsOf([running]);
    const done = job({ status: 'done', result: 'Two invoices.', updatedAt: 3, lastRun: { id: 1, status: 'done' } });
    expect(jobEvents(before, [done])[0]).toMatchObject({
      title: 'Ava finished: Check the inbox',
      body: 'Two invoices.',
    });
    const failed = job({ status: 'failed', note: 'No model', updatedAt: 3, lastRun: { id: 1, status: 'failed' } });
    expect(jobEvents(before, [failed])[0].title).toMatch(/couldn’t/);
    expect(
      jobEvents(before, [job({ ...running, note: 'Waiting for your click in Brave: send it', updatedAt: 3 })])[0].title,
    ).toMatch(/needs your click/);
    // A retry after a failed try is not news
    const retrying = job({ status: 'queued', attempts: 1, updatedAt: 3, lastRun: { id: 1, status: 'failed' } });
    expect(jobEvents(before, [retrying])).toEqual([]);
    expect(jobEvents(before, [running])).toEqual([]);
    // A run he stopped is not news either
    expect(
      jobEvents(before, [job({ status: 'stopped', updatedAt: 3, lastRun: { id: 1, status: 'stopped' } })]),
    ).toEqual([]);
  });

  it('tells a repeating job’s ending by its run, not by its status going back to queued', () => {
    const daily = { schedule: { kind: 'daily' as const, time: '09:00' } };
    const running = job({ ...daily, status: 'running', updatedAt: 2, lastRun: { id: 4, status: 'running' } });
    const before = signsOf([running]);
    const failedRun = job({
      ...daily,
      note: 'The last run failed: x',
      result: 'old',
      updatedAt: 3,
      lastRun: { id: 4, status: 'failed' },
    });
    const events = jobEvents(before, [failedRun]);
    expect(events).toHaveLength(1);
    expect(events[0].title).toMatch(/couldn’t/);
    expect(jobsNeedingHim([failedRun])).toBe(1);
    const stopped = job({ ...daily, result: 'old', updatedAt: 3, lastRun: { id: 4, status: 'stopped' } });
    expect(jobEvents(before, [stopped])).toEqual([]);
  });

  it('tells a run that started and ended between two reads', () => {
    const planned = job({ updatedAt: 1, lastRun: null });
    const before = signsOf([planned]);
    const quick = job({ status: 'done', result: 'It is 09:00.', updatedAt: 5, lastRun: { id: 1, status: 'done' } });
    expect(jobEvents(before, [quick])[0].title).toBe('Ava finished: Check the inbox');
    // And the next run of a repeating job, also between reads
    const daily = { schedule: { kind: 'daily' as const, time: '09:00' } };
    const afterOne = signsOf([job({ ...daily, updatedAt: 5, lastRun: { id: 1, status: 'done' } })]);
    expect(jobEvents(afterOne, [job({ ...daily, updatedAt: 9, lastRun: { id: 2, status: 'done' } })])).toHaveLength(1);
  });

  it('puts what needs him first and counts it', () => {
    const list = [
      job({ id: 'job_doneaaaaaa', status: 'done', updatedAt: 9 }),
      job({ id: 'job_propose123', status: 'proposed' }),
    ];
    expect(sortJobs(list)[0].status).toBe('proposed');
    expect(jobsNeedingHim(list)).toBe(1);
  });
});

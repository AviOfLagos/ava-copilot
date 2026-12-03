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
    const running = job({ status: 'running', updatedAt: 2 });
    expect(jobEvents(null, [running])).toEqual([]);
    const before = signsOf([running]);
    expect(jobEvents(before, [job({ status: 'done', result: 'Two invoices.', updatedAt: 3 })])[0]).toMatchObject({
      title: 'Ava finished: Check the inbox',
      body: 'Two invoices.',
    });
    expect(jobEvents(before, [job({ status: 'failed', note: 'No model', updatedAt: 3 })])[0].title).toMatch(/couldn’t/);
    expect(
      jobEvents(before, [job({ status: 'running', note: 'Waiting for your click in Brave: send it', updatedAt: 3 })])[0]
        .title,
    ).toMatch(/needs your click/);
    // A retry after a failed try is not news
    expect(jobEvents(before, [job({ status: 'queued', attempts: 1, updatedAt: 3 })])).toEqual([]);
    expect(jobEvents(before, [running])).toEqual([]);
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

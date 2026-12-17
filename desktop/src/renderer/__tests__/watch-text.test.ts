import { describe, expect, it } from 'vitest';
import type { Job } from '@protocol';
import { watchLine } from '../chat/watch-text';

const now = new Date(2026, 11, 17, 9, 0).getTime();
const job = (over: Partial<Job> = {}): Job => ({
  id: 'job_aaaaaaaaaa',
  title: 'Watching: the build turns green',
  instructions: '',
  origin: 'chat',
  status: 'queued',
  schedule: null,
  paused: false,
  nextAt: now,
  attempts: 0,
  note: null,
  result: null,
  createdAt: now,
  updatedAt: now,
  conversation: 'job:job_aaaaaaaaaa',
  lastRun: null,
  taskId: null,
  watch: {
    chatId: 'dc_abcdefgh12',
    lookFor: 'the build turns green',
    everyMinutes: 15,
    until: new Date(2026, 11, 17, 17, 0).getTime(),
    checks: 1,
  },
  ...over,
});

describe('Keep watching, in his words (#434)', () => {
  it('says what, how often, until when and how many checks', () => {
    const line = watchLine(job(), now);
    expect(line).toMatch(/^Watching every 15 minutes until .+ \(1 check so far\): the build turns green$/);
  });

  it('says when it is paused, and nothing for a job that is not a watch', () => {
    expect(watchLine(job({ paused: true, note: 'Paused after 60 checks.' }), now)).toBe(
      'Paused: Paused after 60 checks.',
    );
    expect(watchLine(job({ watch: null }), now)).toBe('');
  });
});

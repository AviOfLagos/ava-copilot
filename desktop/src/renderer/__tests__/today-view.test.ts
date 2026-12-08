import { describe, expect, it } from 'vitest';
import {
  asksLine,
  callsLine,
  dayStartOf,
  modelLine,
  runsLine,
  toolWords,
  waitingLine,
} from '../views/today/today-text';

describe('Today’s words', () => {
  it('says what happened in plain words, and nothing for an empty day', () => {
    expect(asksLine({ app: 4, whatsapp: 2 })).toBe('4 in the app, 2 on WhatsApp');
    expect(asksLine({ app: 0, whatsapp: 0 })).toBe('Nothing asked yet today');
    expect(runsLine({ done: 2, failed: 1, other: 0 })).toBe('3 runs: 2 done, 1 failed');
    expect(runsLine({ done: 0, failed: 0, other: 0 })).toBe('None ran today');
    expect(callsLine(1, 1)).toBe('1 call, 1 minute');
    expect(callsLine(0, 0)).toBe('No calls today');
    expect(toolWords('send_file')).toBe('send file');
  });

  it('says what waits on him, or nothing', () => {
    expect(waitingLine({ approvals: 1, tasks: 2 })).toBe(
      'Waiting for you: 1 approval in the Inbox and 2 tasks of Ava’s.',
    );
    expect(waitingLine({ approvals: 0, tasks: 0 })).toBeNull();
  });

  it('says when the model did not answer its daily check (#181), and nothing while it answers', () => {
    const at = Date.UTC(2026, 11, 8, 9, 5);
    expect(
      modelLine({ answering: false, message: 'The provider refused the key.', at, provider: 'openai' }, 'UTC'),
    ).toBe('Ava’s model (openai) did not answer its check at 09:05: The provider refused the key.');
    expect(modelLine({ answering: true, message: 'Answering.', at, provider: 'openai' })).toBeNull();
    expect(modelLine(null)).toBeNull();
  });

  it('the day starts at this Mac’s midnight', () => {
    const start = dayStartOf(Date.now());
    expect(new Date(start).getHours()).toBe(0);
    expect(Date.now() - start).toBeLessThan(25 * 60 * 60_000);
  });
});

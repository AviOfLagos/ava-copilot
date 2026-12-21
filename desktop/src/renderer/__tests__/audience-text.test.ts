import { describe, expect, it } from 'vitest';
import {
  actionLine,
  insightLines,
  logLine,
  paceLine,
  parseList,
  replyProblem,
  stoppedLine,
} from '../views/audience/audience-text';

describe('audience builder text', () => {
  it('reads a list he typed, lower case, no repeats', () => {
    expect(parseList('Founder, PM\nfounder, , Recruiter')).toEqual(['founder', 'pm', 'recruiter']);
  });

  it('says "not read yet" instead of a zero it never read', () => {
    const lines = insightLines({
      reached: 3,
      follows: 3,
      likes: 2,
      replies: 1,
      followBacks: null,
      checked: 0,
      mutualsThisWeek: null,
      mutualsLastWeek: null,
      topics: [],
    });
    expect(lines.find(line => line.label === 'Follow-backs')?.value).toBe('not read yet');
    expect(lines.find(line => line.label === 'Mutuals this week')?.value).toBe('not read yet');
  });

  it('names each action, each stop and each log line plainly', () => {
    expect(actionLine({ kind: 'follow', handle: 'jane', name: 'Jane' })).toBe('Follow @jane (Jane)');
    expect(actionLine({ kind: 'open', handle: 'jane-doe', name: '' })).toBe('Open the page of @jane-doe');
    expect(stoppedLine({ at: 0, reason: 'challenge', detail: 'a captcha' })).toMatch(/pushed back \(a captcha\)/);
    expect(stoppedLine({ at: 0, reason: 'avi', detail: '' })).toBe('Stopped by you.');
    expect(logLine({ at: 0, kind: 'follow', handle: 'jane', ok: false, detail: '' }, 5 * 60_000)).toBe(
      '5 min ago · follow @jane (did not go through)',
    );
  });

  it('shows the pace and checks a reply as the browser will', () => {
    expect(
      paceLine({
        caps: { followsPerHour: 3, followsPerDay: 20, likesPerDay: 30, repliesPerDay: 8, readsPerDay: 40 },
        hours: { start: 9, end: 18, days: [1, 2, 3, 4, 5] },
      }),
    ).toBe('Up to 3 follows an hour and 20 a day, 30 likes, 8 replies; 09:00–18:00, Mon Tue Wed Thu Fri.');
    expect(replyProblem('short')).toMatch(/20–280/);
    expect(replyProblem('A fine reply with a link https://example.com in it')).toMatch(/links/);
    expect(replyProblem('A fine reply about pricing pages and onboarding')).toBeNull();
  });
});

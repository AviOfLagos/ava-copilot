import { describe, expect, it } from 'vitest';
import { activityLine, ago, left, outcomeTone, runState } from '../keys-text';

describe('the Keys view in words (#61)', () => {
  it('says when, how long is left, and how a run stands', () => {
    expect(ago(1_000, 20_000)).toBe('just now');
    expect(ago(0, 5 * 60_000)).toBe('5 min ago');
    expect(left(90_000, 0)).toBe('1 min left');
    expect(left(30_000, 0)).toBe('30 s left');
    expect(runState('waiting')).toBe('Waiting for your Touch ID');
    expect(outcomeTone('ok')).toBe('ok');
    expect(outcomeTone('denied')).toBe('hold');
    expect(outcomeTone('failed')).toBe('off');
  });

  it('names who did what, with secret names and never anything else', () => {
    expect(
      activityLine({
        at: 0,
        source: 'vault',
        agent: null,
        action: 'run',
        outcome: 'ok',
        what: 'p/local',
        names: ['A', 'B'],
      }),
    ).toEqual({ who: 'offboard', what: 'Vault run: p/local', outcome: 'ok', names: 'A, B' });
    expect(
      activityLine({
        at: 0,
        source: 'keys',
        agent: 'claude-code',
        action: 'ask_human',
        outcome: 'done',
        what: 'Enter the code',
        names: [],
      }).who,
    ).toBe('claude-code');
  });
});

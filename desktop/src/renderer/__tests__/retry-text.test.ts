import { describe, expect, it } from 'vitest';
import { retryLine, waitLabel } from '../chat/retry-text';

describe('retry countdown (#212)', () => {
  it('counts down in plain words', () => {
    const retry = { attempt: 2, of: 3, until: 10_000, why: 'busy' as const };
    expect(retryLine(retry, 6_000)).toBe('The model’s provider is busy. Trying again in 4s (try 2 of 3).');
    expect(retryLine(retry, 9_800)).toBe('The model’s provider is busy. Trying again now (try 2 of 3).');
  });

  it('says why: a rate limit, or no connection', () => {
    expect(retryLine({ attempt: 3, of: 3, until: 75_000, why: 'rate-limit' }, 0)).toBe(
      'The model’s provider asked Ava to slow down. Trying again in 1 min 15s (try 3 of 3).',
    );
    expect(retryLine({ attempt: 2, of: 3, until: 2_000, why: 'unreachable' }, 0)).toContain('couldn’t reach');
  });

  it('labels waits', () => {
    expect(waitLabel(400)).toBe('1s');
    expect(waitLabel(60_000)).toBe('1 min');
    expect(waitLabel(-5)).toBe('0s');
  });
});

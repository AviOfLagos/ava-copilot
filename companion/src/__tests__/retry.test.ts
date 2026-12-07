import { describe, expect, it } from 'vitest';
import { retryAfterMs, retryPlan, TRIES_MAX, waitFor, WAIT_MAX_MS } from '../assistant/retry';

const apiError = (statusCode: number, headers: Record<string, string> = {}) => ({
  name: 'AI_APICallError',
  statusCode,
  responseHeaders: headers,
  message: 'x',
});

describe('trying the model again (#212)', () => {
  it('waits and tries again when the provider is busy, with a growing wait', () => {
    expect(retryPlan(apiError(503), 1, 0)).toEqual({ why: 'busy', waitMs: 2000 });
    expect(retryPlan(apiError(529), 2, 0)).toEqual({ why: 'busy', waitMs: 4000 });
  });

  it('follows the provider’s retry-after on a rate limit, capped', () => {
    expect(retryPlan(apiError(429, { 'Retry-After': '7' }), 1, 0)).toEqual({ why: 'rate-limit', waitMs: 7000 });
    expect(retryPlan(apiError(429), 1, 0)).toEqual({ why: 'rate-limit', waitMs: 5000 });
    expect(retryPlan(apiError(429, { 'retry-after': '600' }), 1, 0)!.waitMs).toBe(WAIT_MAX_MS);
    expect(retryAfterMs({ 'retry-after': new Date(10_000).toUTCString() }, 4_000)).toBe(6_000);
    expect(retryAfterMs({}, 0)).toBeNull();
  });

  it('tries again when the model cannot be reached', () => {
    expect(retryPlan(new TypeError('fetch failed'), 1, 0)).toEqual({ why: 'unreachable', waitMs: 2000 });
    // A wrong address shows its fix at once instead of counting down
    expect(retryPlan(Object.assign(new TypeError('fetch failed'), { cause: { code: 'ENOTFOUND' } }), 1, 0)).toBeNull();
    expect(retryPlan(new Error('connect ECONNREFUSED 127.0.0.1:11434'), 1, 0)).toBeNull();
  });

  it('does not try again what another try will not fix, or past the last try', () => {
    expect(retryPlan(apiError(401), 1, 0)).toBeNull();
    expect(retryPlan(apiError(400), 1, 0)).toBeNull();
    expect(retryPlan(apiError(404), 1, 0)).toBeNull();
    expect(retryPlan({ name: 'AbortError' }, 1, 0)).toBeNull();
    expect(retryPlan(new Error('some bug'), 1, 0)).toBeNull();
    expect(retryPlan(apiError(503), TRIES_MAX, 0)).toBeNull();
  });

  it('reads the error inside the SDK’s retry wrapper', () => {
    expect(retryPlan({ name: 'AI_RetryError', lastError: apiError(502) }, 1, 0)?.why).toBe('busy');
  });

  it('stops waiting on his Stop', async () => {
    const stop = new AbortController();
    const waiting = waitFor(60_000, stop.signal);
    stop.abort();
    expect(await waiting).toBe(false);
    expect(await waitFor(1, new AbortController().signal)).toBe(true);
  });
});

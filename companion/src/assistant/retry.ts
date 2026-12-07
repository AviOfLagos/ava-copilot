/**
 * Trying a model call again when its provider is busy, limits him, or cannot be reached (#212, the extension's #189).
 * Ava Brain does this itself, instead of the AI SDK's silent retries, so the window can say why and count down:
 * "The model's provider is busy. Trying again in 4s (2 of 3)". Plain code decides; nothing here calls a model.
 */

export type RetryWhy = 'rate-limit' | 'busy' | 'unreachable';

export interface RetryPlan {
  why: RetryWhy;
  waitMs: number;
}

// Tries in all, the first included
export const TRIES_MAX = 3;
// The longest one wait may be, whatever a provider's retry-after says
export const WAIT_MAX_MS = 60_000;
const BACKOFF_MS = [2_000, 4_000, 8_000];
const RATE_BACKOFF_MS = [5_000, 15_000, 30_000];

type CallError = {
  name?: string;
  statusCode?: number;
  message?: string;
  isRetryable?: boolean;
  responseHeaders?: Record<string, string>;
  lastError?: unknown;
  cause?: unknown;
};

const inner = (error: unknown): CallError => {
  const err = (error ?? {}) as CallError;
  return (err.name === 'AI_RetryError' && err.lastError ? err.lastError : err) as CallError;
};

/** Seconds or an HTTP date in a retry-after header, as milliseconds from `now`; null when there is none. */
export function retryAfterMs(headers: Record<string, string> | undefined, now: number): number | null {
  if (!headers) return null;
  const value = Object.entries(headers)
    .find(([key]) => key.toLowerCase() === 'retry-after')?.[1]
    ?.trim();
  if (!value) return null;
  if (/^\d+(\.\d+)?$/.test(value)) return Math.round(Number(value) * 1000);
  const at = Date.parse(value);
  return Number.isNaN(at) ? null : Math.max(0, at - now);
}

/**
 * Whether a failed call is worth trying again, why, and how long to wait first; null when it is not (a wrong key, a
 * refused request, his Stop) or when `tries` (made so far) is already TRIES_MAX.
 */
export function retryPlan(error: unknown, tries: number, now: number): RetryPlan | null {
  if (tries >= TRIES_MAX) return null;
  const err = inner(error);
  if (err.name === 'AbortError' || err.name === 'TimeoutError') return null;
  const status = err.statusCode;
  const index = Math.max(0, tries - 1);
  if (status === 429) {
    const asked = retryAfterMs(err.responseHeaders, now);
    return { why: 'rate-limit', waitMs: Math.min(WAIT_MAX_MS, asked ?? RATE_BACKOFF_MS[index]) };
  }
  if (status !== undefined && (status >= 500 || status === 408 || status === 409)) {
    const asked = retryAfterMs(err.responseHeaders, now);
    return { why: 'busy', waitMs: Math.min(WAIT_MAX_MS, asked ?? BACKOFF_MS[index]) };
  }
  if (status !== undefined) return null;
  const words = `${err.message ?? ''} ${String((err.cause as { code?: string } | undefined)?.code ?? '')}`;
  // A wrong address or a local model that is off: another try will not fix it, his model setting will
  if (/ECONNREFUSED|ENOTFOUND/i.test(words)) return null;
  if (/fetch failed|ECONNRESET|ETIMEDOUT|EAI_AGAIN|socket hang up|network/i.test(words)) {
    return { why: 'unreachable', waitMs: BACKOFF_MS[index] };
  }
  if (err.isRetryable === true) return { why: 'busy', waitMs: BACKOFF_MS[index] };
  return null;
}

/** Waits `ms`, or less when `signal` stops it; true when the wait ran its course. */
export function waitFor(ms: number, signal: AbortSignal): Promise<boolean> {
  if (signal.aborted) return Promise.resolve(false);
  return new Promise(resolve => {
    const done = (ran: boolean) => {
      clearTimeout(timer);
      signal.removeEventListener('abort', stop);
      resolve(ran);
    };
    const stop = () => done(false);
    const timer = setTimeout(() => done(true), ms);
    signal.addEventListener('abort', stop, { once: true });
  });
}

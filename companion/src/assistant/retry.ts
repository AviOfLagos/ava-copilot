/**
 * Trying a model call again when its provider is busy, limits him, or cannot be reached (#212, the extension's #189).
 * Ava Brain does this itself, instead of the AI SDK's silent retries, so the window can say why and count down:
 * "The model's provider is busy. Trying again in 4s (2 of 3)". Plain code decides; nothing here calls a model.
 */

import { AppError } from '../errors';
import { classifyFailure, innerCallError } from './failure';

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
 * Whether a failed call is worth trying again, why, and how long to wait first; null when it is not (a wrong key, no
 * credit, a refused request, his Stop: see failure.ts) or when `tries` (made so far) is already TRIES_MAX.
 */
export function retryPlan(error: unknown, tries: number, now: number): RetryPlan | null {
  if (tries >= TRIES_MAX) return null;
  // Ava Brain's own errors are never a provider's: the turn shows them as they are
  if (AppError.isInstance(error)) return null;
  const failure = classifyFailure(error);
  const index = Math.max(0, tries - 1);
  const headers = (innerCallError(error) as { responseHeaders?: Record<string, string> }).responseHeaders;
  switch (failure.kind) {
    case 'rate-limit': {
      const asked = retryAfterMs(headers, now);
      return { why: 'rate-limit', waitMs: Math.min(WAIT_MAX_MS, asked ?? RATE_BACKOFF_MS[index]) };
    }
    case 'busy': {
      const asked = failure.status !== undefined ? retryAfterMs(headers, now) : null;
      return { why: 'busy', waitMs: Math.min(WAIT_MAX_MS, asked ?? BACKOFF_MS[index]) };
    }
    case 'unreachable':
      return { why: 'unreachable', waitMs: BACKOFF_MS[index] };
    // A turn that ran out of time, his Stop, and everything that needs him or a different request
    default:
      return null;
  }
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

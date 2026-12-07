import type { ChatLive } from '@protocol';

/**
 * The live line while Ava waits to try her model again (#212): why, and a countdown, in plain words.
 * "The model is busy. Trying again in 4s (try 2 of 3)". Pure, so it is tested without a window.
 */

type Retry = NonNullable<ChatLive['retry']>;

const WHY: Record<Retry['why'], string> = {
  'rate-limit': 'The model’s provider asked Ava to slow down.',
  busy: 'The model’s provider is busy.',
  unreachable: 'Ava couldn’t reach the model.',
};

export function waitLabel(ms: number): string {
  const seconds = Math.max(0, Math.ceil(ms / 1000));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  const rest = seconds % 60;
  return rest ? `${minutes} min ${rest}s` : `${minutes} min`;
}

export function retryLine(retry: Retry, now: number): string {
  const left = retry.until - now;
  const when = left > 500 ? `in ${waitLabel(left)}` : 'now';
  return `${WHY[retry.why]} Trying again ${when} (try ${retry.attempt} of ${retry.of}).`;
}

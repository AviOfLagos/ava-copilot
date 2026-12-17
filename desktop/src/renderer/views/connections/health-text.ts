import type { ConnectionHealth, DesktopConnectionsHealthReply } from '@protocol';

/**
 * The words of the connection health list (#12) at the top of Connections: one line per connection, OK or needs
 * attention, with its one fix. Plain functions, tested on their own.
 */

export const HEALTH_TITLE = 'Are your connections working?';

export const STATE_WORDS: Record<ConnectionHealth['state'], string> = {
  ok: 'OK',
  attention: 'Needs attention',
  off: 'Not set up',
};

/** The line under the title: all good, or how many need him. */
export function healthSummary(reply: DesktopConnectionsHealthReply): string {
  const attention = reply.items.filter(item => item.state === 'attention').length;
  const ok = reply.items.filter(item => item.state === 'ok').length;
  if (attention === 1) return '1 connection needs your attention.';
  if (attention > 1) return `${attention} connections need your attention.`;
  if (!ok) return 'Nothing is connected yet.';
  return ok === 1 ? 'Your connection works.' : `All ${ok} connections work.`;
}

/** The ones to list: anything set up, the ones needing him first. Not set up is left out, to keep it short. */
export function shownHealth(items: readonly ConnectionHealth[]): ConnectionHealth[] {
  const rank = { attention: 0, ok: 1, off: 2 } as const;
  return items.filter(item => item.state !== 'off').sort((a, b) => rank[a.state] - rank[b.state]);
}

/** What the fix button says while it runs: Docker takes a minute or two to start. */
export function fixingWords(item: ConnectionHealth): string {
  return item.fix === 'start_docker' ? 'Starting Docker: this can take a minute…' : 'Fixing…';
}

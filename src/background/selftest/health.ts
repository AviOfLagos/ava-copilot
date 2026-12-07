/**
 * Connection self-test (#174): one harmless real call per connection, and when each last worked. Plain rules, no
 * model and no Chrome, so they are tested on their own; run.ts makes the calls and register.ts keeps the record.
 *
 * Nothing here holds a token, an address or anything read through a connection: only names, times and a reason.
 */

export const CONNECTION_IDS = ['whatsapp', 'drive', 'slack', 'product_api', 'meet_self'] as const;
export type ConnectionId = (typeof CONNECTION_IDS)[number];

export const CONNECTION_NAMES: Record<ConnectionId, string> = {
  whatsapp: 'WhatsApp',
  drive: 'Google Drive',
  slack: 'Slack',
  product_api: 'Product API',
  meet_self: 'Google Meet (finding you on a call)',
};

/** What one check found. `skipped`: the connection is not set up, so there is nothing to test. */
export type CheckOutcome = { kind: 'ok' } | { kind: 'failed'; reason: string } | { kind: 'skipped'; reason: string };

export interface ConnectionEntry {
  // When a check last found it working; null when it never has
  lastOkAt: number | null;
  lastCheckAt: number;
  outcome: CheckOutcome;
}

export type ConnectionHealth = Partial<Record<ConnectionId, ConnectionEntry>>;

// A reason is shown as written; it is code's own words, kept short
const REASON_MAX = 200;

export function record(
  health: ConnectionHealth,
  id: ConnectionId,
  outcome: CheckOutcome,
  now: number,
  // When the connection itself says it last worked (WhatsApp's last message in or out), used instead of the check's
  // own time
  workedAt: number | null = null,
): ConnectionHealth {
  const before = health[id];
  const clipped: CheckOutcome =
    outcome.kind === 'ok' ? outcome : { ...outcome, reason: outcome.reason.slice(0, REASON_MAX) };
  const lastOkAt = outcome.kind === 'ok' ? (workedAt ?? now) : (before?.lastOkAt ?? null);
  return { ...health, [id]: { lastOkAt, lastCheckAt: now, outcome: clipped } };
}

// Once a day is plenty; at most this often from his own click, so a stuck button cannot hammer an API
export const DAILY_CRON = '17 7 * * *';
export const MIN_GAP_MS = 30_000;

export function ago(at: number, now: number): string {
  const seconds = Math.max(0, Math.round((now - at) / 1000));
  if (seconds < 60) return 'just now';
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 48) return `${hours} h ago`;
  return `${Math.round(hours / 24)} days ago`;
}

/** One line per connection, in plain words: "WhatsApp: last worked 2 min ago". Null for one that is not set up. */
export function healthLine(id: ConnectionId, entry: ConnectionEntry | undefined, now: number): string | null {
  const name = CONNECTION_NAMES[id];
  if (!entry || entry.outcome.kind === 'skipped') return null;
  if (entry.outcome.kind === 'ok')
    return `${name}: working, last worked ${ago(entry.lastOkAt ?? entry.lastCheckAt, now)}.`;
  const last = entry.lastOkAt === null ? 'never worked yet' : `last worked ${ago(entry.lastOkAt, now)}`;
  return `${name}: not working (${entry.outcome.reason}), ${last}.`;
}

export function healthLines(health: ConnectionHealth, now: number): string[] {
  return CONNECTION_IDS.flatMap(id => {
    const line = healthLine(id, health[id], now);
    return line ? [line] : [];
  });
}

/** The brief's section: only what is broken is worth his morning; all well is one line. Null when nothing is set up. */
export function briefMarkdown(health: ConnectionHealth, now: number): string | null {
  const tested = CONNECTION_IDS.filter(id => health[id] && health[id].outcome.kind !== 'skipped');
  if (!tested.length) return null;
  const broken = tested.filter(id => health[id]?.outcome.kind === 'failed');
  if (!broken.length) return `All ${tested.length} connections answered their last check.`;
  return broken.map(id => `- ${healthLine(id, health[id], now)}`).join('\n');
}

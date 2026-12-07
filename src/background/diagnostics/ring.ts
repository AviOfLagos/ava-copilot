/**
 * The diagnostics ring (#177): things that used to vanish without a trace, kept as names and counts only. Never a
 * message, an address, a tool's arguments or anything read from a page: a kind, a name code chose, a short reason
 * code chose, and when.
 *
 * - action_dropped: a registered action that could not be built, so Ava's list of what she can do left it out;
 * - tools_cut: connector tools past the prompt's 6,000-character list, which the model never sees by name;
 * - once_stuck: a do-once step left at "started" (cut off before its result was recorded);
 * - unread_step: a step that fell through to "could not be read" (a growth number with no reading).
 *
 * Plain functions here; store.ts keeps the ring in storage.local.
 */

export const DIAGNOSTIC_KINDS = ['action_dropped', 'tools_cut', 'once_stuck', 'unread_step'] as const;
export type DiagnosticKind = (typeof DIAGNOSTIC_KINDS)[number];

export interface DiagnosticEntry {
  kind: DiagnosticKind;
  name: string;
  // The latest short reason, in code's words
  detail: string | null;
  count: number;
  firstAt: number;
  lastAt: number;
}

export type DiagnosticRing = DiagnosticEntry[];

// A ring, not a log: the most recent distinct things only
export const RING_MAX = 50;
const NAME_MAX = 120;
const DETAIL_MAX = 200;

const clip = (text: string, max: number) => text.replace(/\s+/g, ' ').trim().slice(0, max);

/** Adds one sighting: the same kind and name counts up; the oldest distinct entry goes when the ring is full. */
export function addEntry(
  ring: DiagnosticRing,
  kind: DiagnosticKind,
  name: string,
  detail: string | null,
  now: number,
): DiagnosticRing {
  const cleanName = clip(name, NAME_MAX);
  const cleanDetail = detail === null ? null : clip(detail, DETAIL_MAX);
  const index = ring.findIndex(entry => entry.kind === kind && entry.name === cleanName);
  const before = index >= 0 ? ring[index] : null;
  const entry: DiagnosticEntry = {
    kind,
    name: cleanName,
    detail: cleanDetail,
    count: (before?.count ?? 0) + 1,
    firstAt: before?.firstAt ?? now,
    lastAt: now,
  };
  const rest = ring.filter((_, at) => at !== index);
  return [entry, ...rest].sort((a, b) => b.lastAt - a.lastAt).slice(0, RING_MAX);
}

/** Removes the entries of one kind and name (a stuck step he dealt with). */
export function dropEntry(ring: DiagnosticRing, kind: DiagnosticKind, name: string): DiagnosticRing {
  return ring.filter(entry => !(entry.kind === kind && entry.name === name));
}

const KIND_WORDS: Record<DiagnosticKind, string> = {
  action_dropped: 'An action could not be built and was left out',
  tools_cut: 'Connector tools left off the list the model sees',
  once_stuck: 'A step was cut off before its result was recorded',
  unread_step: 'A step could not be read',
};

function ago(at: number, now: number): string {
  const minutes = Math.max(0, Math.round((now - at) / 60_000));
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes} min ago`;
  if (minutes < 48 * 60) return `${Math.round(minutes / 60)} h ago`;
  return `${Math.round(minutes / 1440)} days ago`;
}

/** One plain line per entry, newest first. */
export function diagnosticLines(ring: DiagnosticRing, now: number): string[] {
  return ring.map(entry => {
    const times = entry.count > 1 ? `, ${entry.count} times` : '';
    const detail = entry.detail ? ` (${entry.detail})` : '';
    return `${KIND_WORDS[entry.kind]}: ${entry.name}${detail}. Last ${ago(entry.lastAt, now)}${times}.`;
  });
}

/** What the Ava Keys status and the desktop get: counts by kind, and the lines. */
export function diagnosticSummary(ring: DiagnosticRing, now: number) {
  const counts = Object.fromEntries(DIAGNOSTIC_KINDS.map(kind => [kind, 0])) as Record<DiagnosticKind, number>;
  for (const entry of ring) counts[entry.kind] += 1;
  return { counts, lines: diagnosticLines(ring, now).slice(0, 20) };
}

// A do-once step older than this and still "started" was cut off
export const STUCK_AFTER_MS = 15 * 60_000;

export function isStuck(record: { status: string; ackAt: number | null; startedAt: number }, now: number): boolean {
  return record.status === 'started' && record.ackAt === null && now - record.startedAt >= STUCK_AFTER_MS;
}

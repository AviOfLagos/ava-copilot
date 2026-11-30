import type { DatabaseSync } from 'node:sqlite';
import { BRAIN_MEETINGS_MAX } from '@protocol';
import type { BrainMeeting, BrainMeetingsChangesRequest, DesktopMeetingEntry } from '@protocol';

/**
 * His meeting notes in Ava Brain (docs/desktop-port.md §3, wave 2 "meetings"), for the Ava window to read and search.
 * The extension takes them and sends finished ones on its tick; nothing here records, joins or changes a meeting.
 * In ava.db beside his other data. A meeting's words are kept as sent (`body`), and as one line (`plain`) with its lower-case
 * copy (`haystack`) for search, which runs in SQLite so a few thousand long transcripts are never all read into memory.
 */

// Meetings in one list, and the characters of a snippet
export const MEETINGS_SHOWN = 200;
export const SNIPPET_CHARS = 200;
// The extension's tick sends every 30 s; three missed is "not kept current"
const LIVE_MS = 90_000;
const RECEIVED_AT = 'meetings-received-at';

/** The words a search looks for: lower case, at most eight, each two characters or more. */
export function searchWords(query: string): string[] {
  return [
    ...new Set(
      query
        .toLowerCase()
        .split(/[^\p{L}\p{N}@.+_-]+/u)
        .filter(word => word.length > 1),
    ),
  ].slice(0, 8);
}

/** Everything a search may find in a meeting, in one text (the transcript last, as it is the longest). */
export function searchText(meeting: BrainMeeting): string {
  return [
    meeting.title,
    meeting.topic ?? '',
    meeting.workspace ?? '',
    meeting.participants.join(', '),
    ...meeting.tldr,
    meeting.summary,
    ...meeting.decisions,
    ...meeting.openQuestions,
    ...meeting.actions.map(action => `${action.owner}: ${action.task}`),
    ...meeting.callTasks.map(task => `${task.owner ?? ''}: ${task.said}`),
    ...meeting.followUps.map(update =>
      [update.name, ...update.did, ...update.doing, ...update.next, ...update.blockers].join(' '),
    ),
    meeting.transcript,
  ]
    .filter(Boolean)
    .join('\n')
    .replace(/\s+/g, ' ');
}

/** The note's first line, or the summary so far, cut for a list. */
export function firstLine(meeting: BrainMeeting): string {
  const line = (meeting.tldr[0] ?? meeting.summary ?? meeting.error ?? '').replace(/\s+/g, ' ').trim();
  return line.length > SNIPPET_CHARS ? `${line.slice(0, SNIPPET_CHARS)}…` : line;
}

interface Row {
  id: string;
  entry: string;
  snippet?: string | null;
  start?: number;
  total?: number;
}

export class MeetingStore {
  // When the extension last sent (in memory: after a restart the window says "not current" until its next tick)
  private lastSync: number | null = null;

  constructor(private readonly db: DatabaseSync) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS meetings (
        id TEXT PRIMARY KEY,
        started_at INTEGER NOT NULL,
        body TEXT NOT NULL,
        -- The list's line, so a list never reads the transcripts
        entry TEXT NOT NULL,
        haystack TEXT NOT NULL,
        plain TEXT NOT NULL,
        received_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS meetings_started ON meetings (started_at);
      CREATE TABLE IF NOT EXISTS meetings_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    `);
  }

  /**
   * What changed in the extension: each meeting written as it is there, and, with `keep`, every meeting it no longer
   * sends removed. Only the newest BRAIN_MEETINGS_MAX stay. Returns how many there are.
   */
  applyChanges(change: BrainMeetingsChangesRequest, at: number): number {
    this.db.exec('BEGIN');
    try {
      const put = this.db.prepare(
        `INSERT INTO meetings (id, started_at, body, entry, haystack, plain, received_at) VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (id) DO UPDATE SET started_at = excluded.started_at, body = excluded.body, entry = excluded.entry,
           haystack = excluded.haystack, plain = excluded.plain, received_at = excluded.received_at`,
      );
      for (const meeting of change.meetings) {
        const plain = searchText(meeting);
        put.run(
          meeting.id,
          meeting.startedAt,
          JSON.stringify(meeting),
          JSON.stringify(entry(meeting)),
          plain.toLowerCase(),
          plain,
          at,
        );
      }
      if (change.keep) {
        this.db
          .prepare('DELETE FROM meetings WHERE id NOT IN (SELECT value FROM json_each(?))')
          .run(JSON.stringify(change.keep));
      }
      this.db
        .prepare('DELETE FROM meetings WHERE id NOT IN (SELECT id FROM meetings ORDER BY started_at DESC, id LIMIT ?)')
        .run(BRAIN_MEETINGS_MAX);
      this.db
        .prepare(
          `INSERT INTO meetings_meta (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value`,
        )
        .run(RECEIVED_AT, String(at));
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
    this.lastSync = at;
    return this.count();
  }

  /** The extension asked, with nothing to send: it is still keeping them current. */
  touch(at: number): void {
    this.lastSync = at;
  }

  /** He has not imported (or Ava Brain was reset): no meeting is kept. */
  clear(): void {
    this.db.exec('DELETE FROM meetings; DELETE FROM meetings_meta;');
    this.lastSync = null;
  }

  count(): number {
    return Number((this.db.prepare('SELECT COUNT(*) AS n FROM meetings').get() as { n: number }).n);
  }

  receivedAt(): number | null {
    const row = this.db.prepare('SELECT value FROM meetings_meta WHERE key = ?').get(RECEIVED_AT) as
      { value: string } | undefined;
    return row ? Number(row.value) : null;
  }

  live(at: number): boolean {
    return this.lastSync !== null && at - this.lastSync < LIVE_MS;
  }

  /**
   * Meetings that hold every word of `query`, newest first, with where the first word was found; an empty query gives
   * the newest. `matched` is how many there are in all; at most `limit` are listed.
   */
  search(query: string, limit = MEETINGS_SHOWN): { matched: number; meetings: DesktopMeetingEntry[] } {
    const words = searchWords(query);
    const where = words.length ? `WHERE ${words.map(() => 'instr(haystack, ?) > 0').join(' AND ')}` : '';
    const matched = Number(
      (this.db.prepare(`SELECT COUNT(*) AS n FROM meetings ${where}`).get(...words) as { n: number }).n,
    );
    // Where the first word is, a little before it, in the words as they were said (found in the lower-case copy)
    const before = SNIPPET_CHARS / 2;
    const snippet = words.length
      ? `, max(1, instr(haystack, ?) - ${before}) AS start, length(plain) AS total,
         substr(plain, max(1, instr(haystack, ?) - ${before}), ${SNIPPET_CHARS}) AS snippet`
      : '';
    const rows = this.db
      .prepare(`SELECT id, entry${snippet} FROM meetings ${where} ORDER BY started_at DESC, id LIMIT ?`)
      .all(...(words.length ? [words[0], words[0]] : []), ...words, limit) as unknown as Row[];
    return {
      matched,
      meetings: rows.map(row => {
        const found =
          row.snippet && row.start
            ? wholeWords(row.snippet, row.start > 1, row.start + SNIPPET_CHARS - 1 < (row.total ?? 0))
            : null;
        const line = JSON.parse(row.entry) as DesktopMeetingEntry;
        return found ? { ...line, snippet: found } : line;
      }),
    };
  }

  get(id: string): BrainMeeting | null {
    const row = this.db.prepare('SELECT body FROM meetings WHERE id = ?').get(id) as { body: string } | undefined;
    return row ? (JSON.parse(row.body) as BrainMeeting) : null;
  }
}

/** A piece of text cut out of a longer one, without the half words where it was cut, and "…" there. */
export function wholeWords(piece: string, cutStart: boolean, cutEnd: boolean): string {
  let words = piece.trim().split(' ');
  if (cutStart && words.length > 2) words = words.slice(1);
  if (cutEnd && words.length > 2) words = words.slice(0, -1);
  return `${cutStart ? '…' : ''}${words.join(' ')}${cutEnd ? '…' : ''}`;
}

function entry(meeting: BrainMeeting): DesktopMeetingEntry {
  const snippet = firstLine(meeting);
  return {
    id: meeting.id,
    title: meeting.title,
    platform: meeting.platform,
    startedAt: meeting.startedAt,
    endedAt: meeting.endedAt,
    status: meeting.status,
    workspace: meeting.workspace,
    snippet,
    actions: meeting.actions.length + meeting.callTasks.length,
  };
}

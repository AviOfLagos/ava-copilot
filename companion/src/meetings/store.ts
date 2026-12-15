import type { DatabaseSync } from 'node:sqlite';
import { BRAIN_MEETINGS_MAX } from '@protocol';
import type { BrainMeeting, BrainMeetingsChangesRequest, DesktopMeetingEntry } from '@protocol';
import { PLACE_GRACE_MS } from '../data/store';
import { fail } from '../errors';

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

// A meeting with his place on top of the browser's (meetings_places)
const FROM = 'meetings m LEFT JOIN meetings_places p ON p.id = m.id';
const PLACED = 'CASE WHEN p.id IS NULL THEN m.workspace_id ELSE p.workspace_id END';

interface Row {
  id: string;
  entry: string;
  placed?: string | null;
  snippet?: string | null;
  start?: number;
  total?: number;
}

export class MeetingStore {
  // When the extension last sent (in memory: after a restart the window says "not current" until its next tick)
  private lastSync: number | null = null;

  /**
   * `resolve`: a workspace's id from its name, from the workspaces the extension sent (#429). A meeting from an
   * extension that sent the name only gets its id from it; a name that matches none stays General.
   */
  constructor(
    private readonly db: DatabaseSync,
    private readonly resolve: (name: string) => string | null = () => null,
  ) {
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
      -- Where he put a meeting from the app (#429; workspace_id null: General). handed: the browser was asked too
      CREATE TABLE IF NOT EXISTS meetings_places (
        id TEXT PRIMARY KEY,
        workspace_id TEXT,
        handed INTEGER NOT NULL,
        at INTEGER NOT NULL
      );
    `);
    // A meeting's workspace by id beside its name (#429). Meetings from before keep their name, and get the id from it
    const columns = db.prepare('PRAGMA table_info(meetings)').all() as { name: string }[];
    if (!columns.some(column => column.name === 'workspace_id')) {
      db.exec(`
        ALTER TABLE meetings ADD COLUMN workspace_id TEXT;
        ALTER TABLE meetings ADD COLUMN workspace_name TEXT;
        UPDATE meetings SET workspace_name = json_extract(body, '$.workspace');
      `);
    }
  }

  // Meetings with a name and no id yet: the workspaces may have arrived since, so look again
  private resolveNames(): void {
    const rows = this.db
      .prepare(
        'SELECT DISTINCT workspace_name AS name FROM meetings WHERE workspace_id IS NULL AND workspace_name IS NOT NULL',
      )
      .all() as { name: string }[];
    const set = this.db.prepare(
      'UPDATE meetings SET workspace_id = ? WHERE workspace_id IS NULL AND workspace_name = ?',
    );
    for (const { name } of rows) {
      const id = this.resolve(name);
      if (id) set.run(id, name);
    }
  }

  /**
   * What changed in the extension: each meeting written as it is there, and, with `keep`, every meeting it no longer
   * sends removed. Only the newest BRAIN_MEETINGS_MAX stay. Returns how many there are.
   */
  applyChanges(change: BrainMeetingsChangesRequest, at: number): number {
    this.db.exec('BEGIN');
    try {
      const put = this.db.prepare(
        `INSERT INTO meetings (id, started_at, body, entry, haystack, plain, received_at, workspace_id, workspace_name)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (id) DO UPDATE SET started_at = excluded.started_at, body = excluded.body, entry = excluded.entry,
           haystack = excluded.haystack, plain = excluded.plain, received_at = excluded.received_at,
           workspace_id = excluded.workspace_id, workspace_name = excluded.workspace_name`,
      );
      // A move he handed over gives way once the browser sends the meeting where he put it, or once it had time to
      const settle = this.db.prepare(
        'DELETE FROM meetings_places WHERE id = ? AND handed = 1 AND (workspace_id IS ? OR at <= ?)',
      );
      for (const meeting of change.meetings) {
        const plain = searchText(meeting);
        const workspaceId = meeting.workspaceId ?? (meeting.workspace ? this.resolve(meeting.workspace) : null);
        put.run(
          meeting.id,
          meeting.startedAt,
          JSON.stringify(meeting),
          JSON.stringify(entry(meeting)),
          plain.toLowerCase(),
          plain,
          at,
          workspaceId,
          meeting.workspace,
        );
        settle.run(meeting.id, workspaceId, at - PLACE_GRACE_MS);
      }
      if (change.keep) {
        this.db
          .prepare('DELETE FROM meetings WHERE id NOT IN (SELECT value FROM json_each(?))')
          .run(JSON.stringify(change.keep));
      }
      this.db
        .prepare('DELETE FROM meetings WHERE id NOT IN (SELECT id FROM meetings ORDER BY started_at DESC, id LIMIT ?)')
        .run(BRAIN_MEETINGS_MAX);
      this.db.exec('DELETE FROM meetings_places WHERE id NOT IN (SELECT id FROM meetings)');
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
    this.db.exec('DELETE FROM meetings; DELETE FROM meetings_meta; DELETE FROM meetings_places;');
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
  search(
    query: string,
    limit = MEETINGS_SHOWN,
    workspace?: string | null,
  ): { matched: number; meetings: DesktopMeetingEntry[] } {
    this.resolveNames();
    const words = searchWords(query);
    const clauses = words.map(() => 'instr(haystack, ?) > 0');
    const params: (string | null)[] = [...words];
    if (workspace === null) clauses.push(`${PLACED} IS NULL`);
    else if (workspace !== undefined) {
      clauses.push(`${PLACED} = ?`);
      params.push(workspace);
    }
    const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
    const matched = Number(
      (this.db.prepare(`SELECT COUNT(*) AS n FROM ${FROM} ${where}`).get(...params) as { n: number }).n,
    );
    // Where the first word is, a little before it, in the words as they were said (found in the lower-case copy)
    const before = SNIPPET_CHARS / 2;
    const snippet = words.length
      ? `, max(1, instr(haystack, ?) - ${before}) AS start, length(plain) AS total,
         substr(plain, max(1, instr(haystack, ?) - ${before}), ${SNIPPET_CHARS}) AS snippet`
      : '';
    const rows = this.db
      .prepare(
        `SELECT m.id, entry, ${PLACED} AS placed${snippet} FROM ${FROM} ${where} ORDER BY started_at DESC, m.id LIMIT ?`,
      )
      .all(...(words.length ? [words[0], words[0]] : []), ...params, limit) as unknown as Row[];
    return {
      matched,
      meetings: rows.map(row => {
        const found =
          row.snippet && row.start
            ? wholeWords(row.snippet, row.start > 1, row.start + SNIPPET_CHARS - 1 < (row.total ?? 0))
            : null;
        const line = { ...(JSON.parse(row.entry) as DesktopMeetingEntry), workspaceId: row.placed ?? null };
        return found ? { ...line, snippet: found } : line;
      }),
    };
  }

  get(id: string): BrainMeeting | null {
    this.resolveNames();
    const row = this.db.prepare(`SELECT body, ${PLACED} AS placed FROM ${FROM} WHERE m.id = ?`).get(id) as
      { body: string; placed: string | null } | undefined;
    if (!row) return null;
    const body = JSON.parse(row.body) as BrainMeeting;
    // A meeting in no workspace reads as it was sent
    return row.placed === null && body.workspaceId == null ? body : { ...body, workspaceId: row.placed };
  }

  /** Where the browser's copy says a meeting is (his place from the app left out): what the browser checks a move by. */
  browserWorkspace(id: string): string | null {
    this.resolveNames();
    const row = this.db.prepare('SELECT workspace_id FROM meetings WHERE id = ?').get(id) as
      { workspace_id: string | null } | undefined;
    return row?.workspace_id ?? null;
  }

  /**
   * He put a meeting in another workspace from the app (null: General). It shows there at once; `handed`: the browser
   * was asked to make the same move, and the place gives way when the browser sends the meeting there.
   */
  place(id: string, workspaceId: string | null, handed: boolean, at: number): BrainMeeting {
    if (!this.get(id)) fail('not_found', 'That meeting is no longer in Ava Brain.');
    this.db
      .prepare(
        `INSERT INTO meetings_places (id, workspace_id, handed, at) VALUES (?, ?, ?, ?)
         ON CONFLICT (id) DO UPDATE SET workspace_id = excluded.workspace_id, handed = excluded.handed, at = excluded.at`,
      )
      .run(id, workspaceId, handed ? 1 : 0, at);
    return this.get(id)!;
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
    workspaceId: meeting.workspaceId ?? null,
    snippet,
    actions: meeting.actions.length + meeting.callTasks.length,
  };
}

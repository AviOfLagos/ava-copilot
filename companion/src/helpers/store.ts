import type { DatabaseSync } from 'node:sqlite';

/**
 * Ava's helpers (docs/agent-ui/spec.md §3.4): a piece of a chat's work done on the side, by a run of its own that can
 * never do more than the chat could. One row each in ava.db, so what a helper was allowed and what became of it
 * outlive a restart.
 */

export type HelperStatus = 'queued' | 'working' | 'done' | 'failed' | 'stopped' | 'expired' | 'interrupted';
export const ACTIVE: HelperStatus[] = ['queued', 'working'];

export interface Helper {
  id: string;
  parentChat: string;
  // Written by a model: shown in quotes, capped
  title: string;
  job: string;
  // The tools it may use: what it asked for, of what its chat could use when it started
  envelope: string[];
  status: HelperStatus;
  startedAt: number;
  endedAt: number | null;
  // Its last words, at most REPORT_MAX
  report: string | null;
  // It read the web or a service's answer: what it says may not make its chat act in the turn that reads it
  readWeb: boolean;
  // Its job may hold his private things (the chat had read them): it opens only addresses he wrote himself
  readPrivate: boolean;
  // His own message in the turn that started it, or last wrote to it: the addresses in it are his
  hisWords: string;
  // Its job was written by a chat that had his memory in front of it: once the helper has read anything from
  // outside, it opens only addresses he wrote
  knowsHim: boolean;
}

export const REPORT_MAX = 1500;
export const TITLE_MAX = 40;

interface Row {
  id: string;
  parent_chat: string;
  title: string;
  job: string;
  envelope: string;
  status: string;
  started_at: number;
  ended_at: number | null;
  report: string | null;
  read_web: number;
  read_private: number;
  his_words: string;
  knows_him: number;
}

const helperOf = (row: Row): Helper => ({
  id: row.id,
  parentChat: row.parent_chat,
  title: row.title,
  job: row.job,
  envelope: JSON.parse(row.envelope) as string[],
  status: row.status as HelperStatus,
  startedAt: row.started_at,
  endedAt: row.ended_at,
  report: row.report,
  readWeb: row.read_web === 1,
  readPrivate: row.read_private === 1,
  hisWords: row.his_words,
  knowsHim: row.knows_him === 1,
});

export class HelpersStore {
  constructor(
    private readonly db: DatabaseSync,
    private readonly now: () => number = Date.now,
  ) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS helpers (
        id TEXT PRIMARY KEY,
        parent_chat TEXT NOT NULL,
        title TEXT NOT NULL,
        job TEXT NOT NULL,
        envelope TEXT NOT NULL,
        status TEXT NOT NULL,
        started_at INTEGER NOT NULL,
        ended_at INTEGER,
        report TEXT,
        read_web INTEGER NOT NULL DEFAULT 0,
        read_private INTEGER NOT NULL DEFAULT 0,
        his_words TEXT NOT NULL DEFAULT '',
        knows_him INTEGER NOT NULL DEFAULT 0
      );
      CREATE INDEX IF NOT EXISTS helpers_parent ON helpers (parent_chat, started_at);
    `);
    // Ava Brain started again: no run is behind these rows any more, and none starts again by itself
    db.prepare("UPDATE helpers SET status = 'interrupted', ended_at = ? WHERE status IN ('queued', 'working')").run(
      this.now(),
    );
  }

  create(
    helper: Pick<
      Helper,
      | 'id'
      | 'parentChat'
      | 'title'
      | 'job'
      | 'envelope'
      | 'status'
      | 'readWeb'
      | 'readPrivate'
      | 'hisWords'
      | 'knowsHim'
    >,
  ): Helper {
    this.db
      .prepare(
        `INSERT INTO helpers
           (id, parent_chat, title, job, envelope, status, started_at, read_web, read_private, his_words, knows_him)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        helper.id,
        helper.parentChat,
        helper.title,
        helper.job,
        JSON.stringify(helper.envelope),
        helper.status,
        this.now(),
        helper.readWeb ? 1 : 0,
        helper.readPrivate ? 1 : 0,
        helper.hisWords.slice(0, 4000),
        helper.knowsHim ? 1 : 0,
      );
    return this.get(helper.id)!;
  }

  get(id: string): Helper | null {
    const row = this.db.prepare('SELECT * FROM helpers WHERE id = ?').get(id) as unknown as Row | undefined;
    return row ? helperOf(row) : null;
  }

  forChat(parentChat: string): Helper[] {
    return (
      this.db
        .prepare('SELECT * FROM helpers WHERE parent_chat = ? ORDER BY started_at, rowid')
        .all(parentChat) as unknown as Row[]
    ).map(helperOf);
  }

  active(): Helper[] {
    return (
      this.db
        .prepare("SELECT * FROM helpers WHERE status IN ('queued', 'working') ORDER BY started_at, rowid")
        .all() as unknown as Row[]
    ).map(helperOf);
  }

  working(id: string): boolean {
    // Only one that still waits to start: a helper he stopped is never set going again by a late call
    return (
      this.db
        .prepare("UPDATE helpers SET status = 'working', ended_at = NULL WHERE id = ? AND status = 'queued'")
        .run(id).changes > 0
    );
  }

  /** A finished helper he, or its chat, wrote to again: it waits to start. False when it is still at work. */
  again(id: string): boolean {
    return (
      this.db
        .prepare(
          "UPDATE helpers SET status = 'queued', ended_at = NULL WHERE id = ? AND status NOT IN ('queued', 'working')",
        )
        .run(id).changes > 0
    );
  }

  /** Written to again by a turn of its chat: what that turn had read counts for the helper from now on. */
  carried(id: string, from: { readWeb: boolean; readPrivate: boolean; hisWords: string; knowsHim: boolean }): void {
    this.db
      .prepare(
        'UPDATE helpers SET read_web = MAX(read_web, ?), read_private = MAX(read_private, ?), his_words = ?, knows_him = MAX(knows_him, ?) WHERE id = ?',
      )
      .run(from.readWeb ? 1 : 0, from.readPrivate ? 1 : 0, from.hisWords.slice(0, 4000), from.knowsHim ? 1 : 0, id);
  }

  /** It read the web: kept from then on, whatever else happens to it. */
  readWeb(id: string): void {
    this.db.prepare('UPDATE helpers SET read_web = 1 WHERE id = ?').run(id);
  }

  /** Ends one that was queued or at work; one already ended keeps its first outcome. */
  end(id: string, status: Exclude<HelperStatus, 'queued' | 'working'>, report: string): boolean {
    return (
      this.db
        .prepare(
          "UPDATE helpers SET status = ?, ended_at = ?, report = ? WHERE id = ? AND status IN ('queued', 'working')",
        )
        .run(status, this.now(), report.slice(0, REPORT_MAX), id).changes > 0
    );
  }

  deleteChat(parentChat: string): void {
    this.db.prepare('DELETE FROM helpers WHERE parent_chat = ?').run(parentChat);
  }
}

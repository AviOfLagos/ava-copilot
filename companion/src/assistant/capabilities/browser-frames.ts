import type { DatabaseSync } from 'node:sqlite';

/**
 * The last picture of a browser task that ended, for its card in the chat (docs/agent-ui/spec.md §3.5). One small
 * JPEG per task, the last one only, for window chats only; it never goes to a model and never leaves this Mac, and it
 * is deleted with its chat.
 */

export interface EndedBrowserTask {
  id: string;
  conversation: string;
  task: string;
  startedAt: number;
  endedAt: number;
  outcome: 'finished' | 'stopped';
  site: string | null;
  // A JPEG data URL, or null when no picture was ever taken
  frame: string | null;
}

// A chat keeps this many ended cards
export const ENDED_KEPT = 5;
const WINDOW_CHAT = /^dc_[a-z0-9]{8,40}$/;

export class BrowserFrames {
  constructor(private readonly db: DatabaseSync) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS browser_ended (
        id TEXT PRIMARY KEY,
        conversation TEXT NOT NULL,
        task TEXT NOT NULL,
        started_at INTEGER NOT NULL,
        ended_at INTEGER NOT NULL,
        outcome TEXT NOT NULL,
        site TEXT,
        frame TEXT
      );
      CREATE INDEX IF NOT EXISTS browser_ended_chat ON browser_ended (conversation, ended_at);
    `);
  }

  keep(ended: EndedBrowserTask): void {
    if (!WINDOW_CHAT.test(ended.conversation)) return;
    this.db
      .prepare(
        `INSERT OR REPLACE INTO browser_ended (id, conversation, task, started_at, ended_at, outcome, site, frame)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        ended.id,
        ended.conversation,
        ended.task.slice(0, 2000),
        ended.startedAt,
        ended.endedAt,
        ended.outcome,
        ended.site,
        ended.frame,
      );
    this.db
      .prepare(
        `DELETE FROM browser_ended WHERE conversation = ? AND id NOT IN
           (SELECT id FROM browser_ended WHERE conversation = ? ORDER BY ended_at DESC LIMIT ?)`,
      )
      .run(ended.conversation, ended.conversation, ENDED_KEPT);
  }

  /** The chat's ended tasks, oldest first. */
  forChat(conversation: string): Omit<EndedBrowserTask, 'conversation'>[] {
    const rows = this.db
      .prepare(
        `SELECT id, task, started_at, ended_at, outcome, site, frame FROM browser_ended
         WHERE conversation = ? ORDER BY ended_at`,
      )
      .all(conversation) as {
      id: string;
      task: string;
      started_at: number;
      ended_at: number;
      outcome: string;
      site: string | null;
      frame: string | null;
    }[];
    return rows.map(row => ({
      id: row.id,
      task: row.task,
      startedAt: row.started_at,
      endedAt: row.ended_at,
      outcome: row.outcome === 'stopped' ? 'stopped' : 'finished',
      site: row.site,
      frame: row.frame,
    }));
  }

  deleteChat(conversation: string): void {
    this.db.prepare('DELETE FROM browser_ended WHERE conversation = ?').run(conversation);
  }
}

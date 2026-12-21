import type { DatabaseSync } from 'node:sqlite';
import { AGENT_DM_TEXT_MAX } from '@protocol';
import type { AgentDmFrom, AgentDmMessage } from '@protocol';
import { wrapUntrusted } from '../workflows/executors';

/**
 * Each agent's DM thread (docs/team-plan.md §1, #47): his messages, Ava passing his words on, and the agent's answers
 * and reports, in ava.db beside its runs. The Inbox in the window draws it; the runner reads it into the agent's turn.
 */

// Messages kept per agent; older ones go
export const DMS_KEPT = 200;
// The newest messages an agent reads when it answers
export const DM_CONTEXT = 12;

export class AgentDmStore {
  constructor(private readonly db: DatabaseSync) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS agent_dms (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        agent_id TEXT NOT NULL,
        sender TEXT NOT NULL CHECK (sender IN ('avi', 'ava', 'agent')),
        text TEXT NOT NULL,
        at INTEGER NOT NULL,
        answering INTEGER NOT NULL DEFAULT 0,
        read_at INTEGER
      );
      CREATE INDEX IF NOT EXISTS agent_dms_agent ON agent_dms (agent_id, id);
    `);
  }

  add(agentId: string, from: AgentDmFrom, text: string, at: number, answering = false): AgentDmMessage {
    const kept = text.length > AGENT_DM_TEXT_MAX ? `${text.slice(0, AGENT_DM_TEXT_MAX - 1)}…` : text;
    // His own words and Ava's are read as they are written
    const readAt = from === 'agent' ? null : at;
    const result = this.db
      .prepare('INSERT INTO agent_dms (agent_id, sender, text, at, answering, read_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(agentId, from, kept, at, answering ? 1 : 0, readAt);
    this.db
      .prepare(
        'DELETE FROM agent_dms WHERE agent_id = ? AND id NOT IN (SELECT id FROM agent_dms WHERE agent_id = ? ORDER BY id DESC LIMIT ?)',
      )
      .run(agentId, agentId, DMS_KEPT);
    return {
      id: Number(result.lastInsertRowid),
      agentId,
      from,
      text: kept,
      at,
      answering: from === 'agent' && answering,
      unread: readAt === null,
    };
  }

  /** The newest messages, oldest first. */
  list(agentId: string, limit = 100): AgentDmMessage[] {
    const rows = this.db
      .prepare('SELECT * FROM agent_dms WHERE agent_id = ? ORDER BY id DESC LIMIT ?')
      .all(agentId, limit) as Record<string, unknown>[];
    return rows.reverse().map(toMessage);
  }

  last(agentId: string): AgentDmMessage | null {
    const row = this.db.prepare('SELECT * FROM agent_dms WHERE agent_id = ? ORDER BY id DESC LIMIT 1').get(agentId) as
      Record<string, unknown> | undefined;
    return row ? toMessage(row) : null;
  }

  unread(agentId: string): number {
    const row = this.db
      .prepare('SELECT COUNT(*) AS n FROM agent_dms WHERE agent_id = ? AND read_at IS NULL')
      .get(agentId) as { n: number };
    return Number(row.n);
  }

  markRead(agentId: string, at: number): void {
    this.db.prepare('UPDATE agent_dms SET read_at = ? WHERE agent_id = ? AND read_at IS NULL').run(at, agentId);
  }
}

function toMessage(row: Record<string, unknown>): AgentDmMessage {
  const from = String(row.sender) as AgentDmFrom;
  return {
    id: Number(row.id),
    agentId: String(row.agent_id),
    from,
    text: String(row.text),
    at: Number(row.at),
    answering: from === 'agent' && Number(row.answering) === 1,
    unread: row.read_at === null,
  };
}

/**
 * The DM as the agent reads it: who said what, oldest first. Its own earlier answers may carry what a page said, so
 * they are fenced as outside content: only his words, and Ava passing them on, are read as asks.
 */
export function dmContext(messages: readonly AgentDmMessage[], agentName: string): string {
  return messages
    .slice(-DM_CONTEXT)
    .map(message =>
      message.from === 'avi'
        ? `The user: ${message.text}`
        : message.from === 'ava'
          ? `Ava (passing on the user’s words): ${message.text}`
          : `You (${agentName}), earlier, may quote outside text:\n${wrapUntrusted(message.text)}`,
    )
    .join('\n');
}

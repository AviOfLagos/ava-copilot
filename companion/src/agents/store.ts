import type { DatabaseSync } from 'node:sqlite';
import { brainAgentSchema } from '@protocol';
import type { BrainAgent } from '@protocol';

/**
 * Agents in Ava Brain's store (docs/desktop-app.md §7.4, D7c): the extension's created agents as it last sent them,
 * each schedule's next time, and the runs made here. In ava.db beside the conversations. Never a key.
 */

export type BrainRunStatus = 'running' | 'ok' | 'error';

export interface BrainRun {
  id: number;
  agentId: string;
  occasion: string;
  // The schedule time it was for (null: run now)
  dueAt: number | null;
  startedAt: number;
  endedAt: number | null;
  status: BrainRunStatus;
  answer: string | null;
  error: string | null;
}

// Runs kept per agent; older ones go
export const RUNS_KEPT = 50;

export class AgentStore {
  constructor(private readonly db: DatabaseSync) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS agents (id TEXT PRIMARY KEY, profile TEXT NOT NULL, synced_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS agent_next (
        agent_id TEXT NOT NULL,
        idx INTEGER NOT NULL,
        cron TEXT NOT NULL,
        next_at INTEGER,
        PRIMARY KEY (agent_id, idx)
      );
      CREATE TABLE IF NOT EXISTS agent_runs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        agent_id TEXT NOT NULL,
        occasion TEXT NOT NULL,
        due_at INTEGER,
        started_at INTEGER NOT NULL,
        ended_at INTEGER,
        status TEXT NOT NULL CHECK (status IN ('running', 'ok', 'error')),
        answer TEXT,
        error TEXT
      );
      CREATE INDEX IF NOT EXISTS agent_runs_agent ON agent_runs (agent_id, id);
    `);
  }

  /** The extension's agents as they are now: new and changed ones kept, the ones it no longer has removed. */
  replace(agents: readonly BrainAgent[], at: number): void {
    const ids = new Set(agents.map(agent => agent.id));
    for (const old of this.list()) {
      if (ids.has(old.id)) continue;
      this.db.prepare('DELETE FROM agents WHERE id = ?').run(old.id);
      this.db.prepare('DELETE FROM agent_next WHERE agent_id = ?').run(old.id);
    }
    this.db
      .prepare(
        "INSERT INTO settings (key, value) VALUES ('agents-synced-at', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
      )
      .run(String(at));
    const put = this.db.prepare(
      'INSERT INTO agents (id, profile, synced_at) VALUES (?, ?, ?) ON CONFLICT(id) DO UPDATE SET profile = excluded.profile, synced_at = excluded.synced_at',
    );
    for (const agent of agents) put.run(agent.id, JSON.stringify(agent), at);
  }

  /** When the extension last sent the agents (0: never). */
  lastSyncAt(): number {
    const row = this.db.prepare("SELECT value FROM settings WHERE key = 'agents-synced-at'").get() as
      { value: string } | undefined;
    return row ? Number(row.value) || 0 : 0;
  }

  /** The schedule times run here since `since`, so the extension does not run them again. */
  ranSince(since: number): { agentId: string; dueAt: number }[] {
    const rows = this.db
      .prepare(
        'SELECT agent_id, due_at FROM agent_runs WHERE due_at IS NOT NULL AND due_at >= ? ORDER BY id DESC LIMIT 200',
      )
      .all(since) as { agent_id: string; due_at: number }[];
    return rows.map(row => ({ agentId: row.agent_id, dueAt: Number(row.due_at) }));
  }

  list(): BrainAgent[] {
    const rows = this.db.prepare('SELECT profile FROM agents ORDER BY id').all() as { profile: string }[];
    const agents: BrainAgent[] = [];
    for (const row of rows) {
      try {
        const parsed = brainAgentSchema.safeParse(JSON.parse(row.profile));
        if (parsed.success) agents.push(parsed.data);
      } catch {
        // A broken row is skipped: the next sync writes it again
      }
    }
    return agents;
  }

  get(id: string): BrainAgent | undefined {
    return this.list().find(agent => agent.id === id);
  }

  /** A schedule's next time, kept with the cron it was worked out for (a changed cron starts again). */
  next(agentId: string, idx: number): { cron: string; nextAt: number | null } | undefined {
    const row = this.db
      .prepare('SELECT cron, next_at FROM agent_next WHERE agent_id = ? AND idx = ?')
      .get(agentId, idx) as { cron: string; next_at: number | null } | undefined;
    return row ? { cron: row.cron, nextAt: row.next_at } : undefined;
  }

  setNext(agentId: string, idx: number, cron: string, nextAt: number | null): void {
    this.db
      .prepare(
        'INSERT INTO agent_next (agent_id, idx, cron, next_at) VALUES (?, ?, ?, ?) ON CONFLICT(agent_id, idx) DO UPDATE SET cron = excluded.cron, next_at = excluded.next_at',
      )
      .run(agentId, idx, cron, nextAt);
  }

  /** Schedules past the agent's count go (it has fewer now). */
  trimNext(agentId: string, count: number): void {
    this.db.prepare('DELETE FROM agent_next WHERE agent_id = ? AND idx >= ?').run(agentId, count);
  }

  startRun(agentId: string, occasion: string, dueAt: number | null, at: number): number {
    const result = this.db
      .prepare("INSERT INTO agent_runs (agent_id, occasion, due_at, started_at, status) VALUES (?, ?, ?, ?, 'running')")
      .run(agentId, occasion, dueAt, at);
    this.db
      .prepare(
        'DELETE FROM agent_runs WHERE agent_id = ? AND id NOT IN (SELECT id FROM agent_runs WHERE agent_id = ? ORDER BY id DESC LIMIT ?)',
      )
      .run(agentId, agentId, RUNS_KEPT);
    return Number(result.lastInsertRowid);
  }

  endRun(id: number, status: Exclude<BrainRunStatus, 'running'>, text: string, at: number): void {
    this.db
      .prepare('UPDATE agent_runs SET status = ?, ended_at = ?, answer = ?, error = ? WHERE id = ?')
      .run(status, at, status === 'ok' ? text : null, status === 'error' ? text : null, id);
  }

  /** Runs still marked running when Ava Brain stopped: they ended with it. */
  endInterrupted(at: number): void {
    this.db
      .prepare("UPDATE agent_runs SET status = 'error', ended_at = ?, error = ? WHERE status = 'running'")
      .run(at, 'Ava Brain stopped during this run.');
  }

  runs(agentId: string, limit = 10): BrainRun[] {
    const rows = this.db
      .prepare('SELECT * FROM agent_runs WHERE agent_id = ? ORDER BY id DESC LIMIT ?')
      .all(agentId, limit) as Record<string, unknown>[];
    return rows.map(row => ({
      id: Number(row.id),
      agentId: String(row.agent_id),
      occasion: String(row.occasion),
      dueAt: row.due_at === null ? null : Number(row.due_at),
      startedAt: Number(row.started_at),
      endedAt: row.ended_at === null ? null : Number(row.ended_at),
      status: row.status as BrainRunStatus,
      answer: (row.answer as string | null) ?? null,
      error: (row.error as string | null) ?? null,
    }));
  }

  /** Runs started since `since` (today's, for its runs-per-day). */
  runsSince(agentId: string, since: number): number {
    const row = this.db
      .prepare('SELECT COUNT(*) AS n FROM agent_runs WHERE agent_id = ? AND started_at >= ?')
      .get(agentId, since) as { n: number };
    return Number(row.n);
  }
}

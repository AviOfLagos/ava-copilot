import type { DatabaseSync } from 'node:sqlite';
import { failureKindSchema, RUN_KINDS, RUN_OUTCOMES } from '@protocol';
import type { FailureKind, RunLogEntry } from '@protocol';

/**
 * The local run log (#179): one line per model run on this Mac, in ava.db. Always on, never sent anywhere, and
 * content-free: the model's name, tokens in and out, milliseconds, the outcome and its failure class, the steps and
 * the retries. Never what was asked or answered, nor a conversation's id. The newest RUNS_KEPT lines, at most
 * RUNS_KEEP_DAYS old, are kept.
 */

export const RUNS_KEPT = 5000;
export const RUNS_KEEP_DAYS = 90;
const DAY_MS = 24 * 60 * 60_000;

export type NewRun = Omit<RunLogEntry, 'id'>;

interface Row {
  id: number;
  at: number;
  kind: string;
  provider: string;
  model: string;
  tokens_in: number | null;
  tokens_out: number | null;
  ms: number;
  outcome: string;
  failure: string | null;
  steps: number;
  retries: number;
  retry_why: string | null;
}

const RETRY_WHY = new Set(['rate-limit', 'busy', 'unreachable']);
const int = (value: number | null) =>
  value === null || !Number.isFinite(value) ? null : Math.max(0, Math.round(value));

export class RunLog {
  private added = 0;

  constructor(private readonly db: DatabaseSync) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS run_log (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        at INTEGER NOT NULL,
        kind TEXT NOT NULL,
        provider TEXT NOT NULL,
        model TEXT NOT NULL,
        tokens_in INTEGER,
        tokens_out INTEGER,
        ms INTEGER NOT NULL,
        outcome TEXT NOT NULL,
        failure TEXT,
        steps INTEGER NOT NULL,
        retries INTEGER NOT NULL,
        retry_why TEXT
      );
      CREATE INDEX IF NOT EXISTS run_log_at ON run_log (at);
    `);
  }

  add(run: NewRun): void {
    this.db
      .prepare(
        `INSERT INTO run_log (at, kind, provider, model, tokens_in, tokens_out, ms, outcome, failure, steps, retries, retry_why)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        run.at,
        run.kind,
        run.provider.slice(0, 60),
        run.model.slice(0, 200),
        int(run.tokensIn),
        int(run.tokensOut),
        Math.max(0, Math.round(run.ms)),
        run.outcome,
        run.failure,
        Math.max(0, run.steps),
        Math.max(0, run.retries),
        run.retryWhy,
      );
    // Pruned now and then, not on every run
    if (++this.added % 50 === 1) this.prune(run.at);
  }

  prune(now: number): void {
    this.db.prepare('DELETE FROM run_log WHERE at < ?').run(now - RUNS_KEEP_DAYS * DAY_MS);
    this.db
      .prepare('DELETE FROM run_log WHERE id <= (SELECT id FROM run_log ORDER BY id DESC LIMIT 1 OFFSET ?)')
      .run(RUNS_KEPT);
  }

  /** The newest runs, newest first. */
  list(limit: number): RunLogEntry[] {
    const rows = this.db.prepare('SELECT * FROM run_log ORDER BY id DESC LIMIT ?').all(limit) as unknown as Row[];
    return rows.map(row => ({
      id: row.id,
      at: row.at,
      kind: (RUN_KINDS as readonly string[]).includes(row.kind) ? (row.kind as RunLogEntry['kind']) : 'helper',
      provider: row.provider,
      model: row.model,
      tokensIn: row.tokens_in,
      tokensOut: row.tokens_out,
      ms: row.ms,
      outcome: (RUN_OUTCOMES as readonly string[]).includes(row.outcome)
        ? (row.outcome as RunLogEntry['outcome'])
        : 'failed',
      failure: failureKindSchema.safeParse(row.failure).success ? (row.failure as FailureKind) : null,
      steps: row.steps,
      retries: row.retries,
      retryWhy: row.retry_why && RETRY_WHY.has(row.retry_why) ? (row.retry_why as RunLogEntry['retryWhy']) : null,
    }));
  }

  totals(): { runs: number; failed: number; tokensIn: number; tokensOut: number; since: number | null } {
    const row = this.db
      .prepare(
        `SELECT COUNT(*) AS runs, SUM(outcome = 'failed') AS failed, SUM(tokens_in) AS tokens_in,
         SUM(tokens_out) AS tokens_out, MIN(at) AS since FROM run_log`,
      )
      .get() as {
      runs: number;
      failed: number | null;
      tokens_in: number | null;
      tokens_out: number | null;
      since: number | null;
    };
    return {
      runs: Number(row.runs),
      failed: Number(row.failed ?? 0),
      tokensIn: Number(row.tokens_in ?? 0),
      tokensOut: Number(row.tokens_out ?? 0),
      since: row.since ?? null,
    };
  }
}

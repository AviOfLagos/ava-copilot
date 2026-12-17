import { randomBytes } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { failureKindSchema, JOB_RESULT_MAX, jobScheduleSchema, jobWatchSchema } from '@protocol';
import type { FailureKind, Job, JobRun, JobSchedule, JobStatus, JobWatch } from '@protocol';

/**
 * Ava's jobs in ava.db (docs/desktop-tasks-browser.md, part 2): what to do, when, how it stands, and each run with
 * its log and result. Never a key. Runs kept per job are capped; a deleted job takes its runs with it.
 */

export const JOB_RUNS_KEPT = 30;
export const JOBS_MAX = 500;
const LOG_MAX = 60;

export type JobOrigin = Job['origin'];
export type JobRunStatus = JobRun['status'];

interface JobRow {
  id: string;
  title: string;
  instructions: string;
  origin: string;
  status: string;
  schedule: string | null;
  paused: number;
  next_at: number | null;
  attempts: number;
  note: string | null;
  result: string | null;
  created_at: number;
  updated_at: number;
  task_id: string | null;
  watch: string | null;
  last_run_id: number | null;
  last_run_status: string | null;
}

// Each job with its newest run's id and status
const SELECT_JOBS = `SELECT j.*,
  (SELECT r.id FROM ava_job_runs r WHERE r.job_id = j.id ORDER BY r.id DESC LIMIT 1) AS last_run_id,
  (SELECT r.status FROM ava_job_runs r WHERE r.job_id = j.id ORDER BY r.id DESC LIMIT 1) AS last_run_status
  FROM ava_jobs j`;

interface RunRow {
  id: number;
  started_at: number;
  ended_at: number | null;
  status: string;
  result: string | null;
  error: string | null;
  failure: string | null;
  log: string;
}

export const conversationOf = (id: string) => `job:${id}`;
export const jobIdOf = (conversation: string) => (/^job:(job_[A-Za-z0-9_-]{8,40})$/.exec(conversation) ?? [])[1];

function parseWatch(raw: string | null): JobWatch | null {
  if (!raw) return null;
  try {
    const parsed = jobWatchSchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

function parseSchedule(raw: string | null): JobSchedule | null {
  if (!raw) return null;
  try {
    const parsed = jobScheduleSchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

const cut = (text: string | null, max: number) => (text && text.length > max ? `${text.slice(0, max - 1)}…` : text);

export class JobStore {
  constructor(private readonly db: DatabaseSync) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS ava_jobs (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        instructions TEXT NOT NULL,
        origin TEXT NOT NULL,
        status TEXT NOT NULL,
        schedule TEXT,
        paused INTEGER NOT NULL DEFAULT 0,
        next_at INTEGER,
        attempts INTEGER NOT NULL DEFAULT 0,
        note TEXT,
        result TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS ava_jobs_next ON ava_jobs (status, next_at);
      CREATE TABLE IF NOT EXISTS ava_job_runs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        job_id TEXT NOT NULL,
        started_at INTEGER NOT NULL,
        ended_at INTEGER,
        status TEXT NOT NULL,
        result TEXT,
        error TEXT,
        log TEXT NOT NULL DEFAULT '[]'
      );
      CREATE INDEX IF NOT EXISTS ava_job_runs_job ON ava_job_runs (job_id, id);
    `);
    // Added after the first release of jobs
    const columns = db.prepare('PRAGMA table_info(ava_jobs)').all() as unknown as { name: string }[];
    if (!columns.some(column => column.name === 'task_id')) db.exec('ALTER TABLE ava_jobs ADD COLUMN task_id TEXT');
    // A watch on a chat (#434)
    if (!columns.some(column => column.name === 'watch')) db.exec('ALTER TABLE ava_jobs ADD COLUMN watch TEXT');
    // Why a run failed, as code classed it (#175)
    const runColumns = db.prepare('PRAGMA table_info(ava_job_runs)').all() as unknown as { name: string }[];
    if (!runColumns.some(column => column.name === 'failure'))
      db.exec('ALTER TABLE ava_job_runs ADD COLUMN failure TEXT');
  }

  private view(row: JobRow): Job {
    return {
      id: row.id,
      title: row.title,
      instructions: row.instructions,
      origin: row.origin as JobOrigin,
      status: row.status as JobStatus,
      schedule: parseSchedule(row.schedule),
      paused: row.paused === 1,
      nextAt: row.next_at,
      attempts: row.attempts,
      note: row.note,
      result: row.result,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      conversation: conversationOf(row.id),
      taskId: row.task_id ?? null,
      watch: parseWatch(row.watch ?? null),
      lastRun:
        row.last_run_id !== null && row.last_run_status !== null
          ? { id: row.last_run_id, status: row.last_run_status as JobRunStatus }
          : null,
    };
  }

  count(): number {
    return (this.db.prepare('SELECT COUNT(*) AS n FROM ava_jobs').get() as { n: number }).n;
  }

  add(job: {
    title: string;
    instructions: string;
    origin: JobOrigin;
    status: 'proposed' | 'queued';
    schedule: JobSchedule | null;
    nextAt: number | null;
    note?: string | null;
    taskId?: string | null;
    watch?: JobWatch | null;
    at: number;
  }): Job {
    const id = `job_${randomBytes(9).toString('base64url')}`;
    this.db
      .prepare(
        `INSERT INTO ava_jobs (id, title, instructions, origin, status, schedule, next_at, note, task_id, created_at, updated_at, watch)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        job.title,
        job.instructions,
        job.origin,
        job.status,
        job.schedule ? JSON.stringify(job.schedule) : null,
        job.nextAt,
        job.note ?? null,
        job.taskId ?? null,
        job.at,
        job.at,
        job.watch ? JSON.stringify(job.watch) : null,
      );
    return this.get(id)!;
  }

  get(id: string): Job | null {
    const row = this.db.prepare(`${SELECT_JOBS} WHERE j.id = ?`).get(id) as JobRow | undefined;
    return row ? this.view(row) : null;
  }

  /** Newest first. */
  list(): Job[] {
    return (
      this.db.prepare(`${SELECT_JOBS} ORDER BY j.created_at DESC LIMIT ?`).all(JOBS_MAX) as unknown as JobRow[]
    ).map(row => this.view(row));
  }

  /** The watch on a chat still going (#434): queued or running, paused or not. */
  watching(chatId: string): Job | null {
    const rows = this.db
      .prepare(
        `${SELECT_JOBS} WHERE j.watch IS NOT NULL AND j.status IN ('queued', 'running') ORDER BY j.created_at DESC LIMIT 20`,
      )
      .all() as unknown as JobRow[];
    return rows.map(row => this.view(row)).find(job => job.watch?.chatId === chatId) ?? null;
  }

  /** Queued jobs whose time has come, oldest due first; paused ones wait. */
  due(now: number): Job[] {
    return (
      this.db
        .prepare(
          `${SELECT_JOBS} WHERE j.status = 'queued' AND j.paused = 0 AND j.next_at IS NOT NULL AND j.next_at <= ? ORDER BY j.next_at LIMIT 20`,
        )
        .all(now) as unknown as JobRow[]
    ).map(row => this.view(row));
  }

  update(
    id: string,
    changes: Partial<Pick<Job, 'status' | 'paused' | 'nextAt' | 'attempts' | 'note' | 'result' | 'watch'>>,
    at: number,
  ): Job | null {
    const job = this.get(id);
    if (!job) return null;
    const next = { ...job, ...changes };
    this.db
      .prepare(
        'UPDATE ava_jobs SET status = ?, paused = ?, next_at = ?, attempts = ?, note = ?, result = ?, updated_at = ?, watch = ? WHERE id = ?',
      )
      .run(
        next.status,
        next.paused ? 1 : 0,
        next.nextAt,
        next.attempts,
        cut(next.note, 500),
        cut(next.result, JOB_RESULT_MAX),
        at,
        next.watch ? JSON.stringify(next.watch) : null,
        id,
      );
    return this.get(id);
  }

  remove(id: string): void {
    this.db.prepare('DELETE FROM ava_job_runs WHERE job_id = ?').run(id);
    this.db.prepare('DELETE FROM ava_jobs WHERE id = ?').run(id);
  }

  startRun(jobId: string, at: number): number {
    const result = this.db
      .prepare("INSERT INTO ava_job_runs (job_id, started_at, status) VALUES (?, ?, 'running')")
      .run(jobId, at);
    // Older runs go
    this.db
      .prepare(
        'DELETE FROM ava_job_runs WHERE job_id = ? AND id NOT IN (SELECT id FROM ava_job_runs WHERE job_id = ? ORDER BY id DESC LIMIT ?)',
      )
      .run(jobId, jobId, JOB_RUNS_KEPT);
    return Number(result.lastInsertRowid);
  }

  logRun(runId: number, line: string): void {
    const row = this.db.prepare('SELECT log FROM ava_job_runs WHERE id = ?').get(runId) as { log: string } | undefined;
    if (!row) return;
    let log: string[] = [];
    try {
      log = JSON.parse(row.log) as string[];
    } catch {
      log = [];
    }
    log = [...log, cut(line, 300)!].slice(-LOG_MAX);
    this.db.prepare('UPDATE ava_job_runs SET log = ? WHERE id = ?').run(JSON.stringify(log), runId);
  }

  endRun(
    runId: number,
    end: {
      status: JobRunStatus;
      result?: string | null;
      error?: string | null;
      failure?: FailureKind | null;
      at: number;
    },
  ): void {
    this.db
      .prepare('UPDATE ava_job_runs SET status = ?, result = ?, error = ?, failure = ?, ended_at = ? WHERE id = ?')
      .run(
        end.status,
        cut(end.result ?? null, JOB_RESULT_MAX),
        cut(end.error ?? null, 1000),
        end.failure ?? null,
        end.at,
        runId,
      );
  }

  runs(jobId: string): JobRun[] {
    return (
      this.db
        .prepare('SELECT * FROM ava_job_runs WHERE job_id = ? ORDER BY id DESC LIMIT ?')
        .all(jobId, JOB_RUNS_KEPT) as unknown as RunRow[]
    ).map(row => {
      let log: string[] = [];
      try {
        log = JSON.parse(row.log) as string[];
      } catch {
        log = [];
      }
      return {
        id: row.id,
        startedAt: row.started_at,
        endedAt: row.ended_at,
        status: row.status as JobRunStatus,
        result: row.result,
        error: row.error,
        failure: failureKindSchema.safeParse(row.failure).success ? (row.failure as FailureKind) : null,
        log,
      };
    });
  }

  /** After a restart: runs that were going are interrupted, and their jobs wait to run again. */
  endInterrupted(at: number): string[] {
    const ids = (
      this.db.prepare("SELECT id FROM ava_jobs WHERE status = 'running'").all() as unknown as { id: string }[]
    ).map(row => row.id);
    this.db
      .prepare("UPDATE ava_job_runs SET status = 'interrupted', ended_at = ?, error = ? WHERE status = 'running'")
      .run(at, 'Ava Brain stopped while this ran.');
    for (const id of ids) {
      this.update(
        id,
        { status: 'queued', nextAt: at, note: 'Ava Brain restarted during the last run; it runs again.' },
        at,
      );
    }
    return ids;
  }
}

import type { DatabaseSync } from 'node:sqlite';
import { MIRROR_CHANGES_MAX } from '@protocol';
import type { z } from 'zod';
import { fail } from '../errors';

// The last failures the extension told of, for the app to show
const FAILED_KEPT = 10;

export interface Queued<C> {
  id: string;
  at: number;
  change: C;
}

/**
 * One feature's picture from the extension, his changes from the app that it has not made yet, and the ones it could
 * not make (docs/desktop-port.md §3, workflows and skills), in ava.db under the feature's own tables. A newer change to
 * the same thing (`targetOf`) replaces one still waiting. Never a secret: the pictures carry no keys or tokens.
 */
export class MirrorStore<M, C> {
  private readonly tables: { mirror: string; changes: string; failed: string };

  constructor(
    private readonly db: DatabaseSync,
    feature: 'workflows' | 'skills',
    private readonly schemas: { mirror: z.ZodType<M>; change: z.ZodType<C> },
    private readonly targetOf: (change: C) => string,
    private readonly newId: () => string = () => crypto.randomUUID(),
  ) {
    this.tables = {
      mirror: `${feature}_view_mirror`,
      changes: `${feature}_view_changes`,
      failed: `${feature}_view_failed`,
    };
    db.exec(`
      CREATE TABLE IF NOT EXISTS ${this.tables.mirror} (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        mirror TEXT NOT NULL,
        received_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS ${this.tables.changes} (
        id TEXT PRIMARY KEY,
        at INTEGER NOT NULL,
        target TEXT NOT NULL,
        change TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS ${this.tables.failed} (
        id TEXT PRIMARY KEY,
        at INTEGER NOT NULL,
        message TEXT NOT NULL
      );
    `);
  }

  putMirror(mirror: M, at: number): void {
    this.db
      .prepare(
        `INSERT INTO ${this.tables.mirror} (id, mirror, received_at) VALUES (1, ?, ?) ON CONFLICT (id) DO UPDATE SET mirror = excluded.mirror, received_at = excluded.received_at`,
      )
      .run(JSON.stringify(mirror), at);
  }

  /** The last picture, or null (none yet, or one this version cannot read). */
  mirror(): { mirror: M; receivedAt: number } | null {
    const row = this.db.prepare(`SELECT mirror, received_at FROM ${this.tables.mirror} WHERE id = 1`).get() as
      { mirror: string; received_at: number } | undefined;
    if (!row) return null;
    try {
      const parsed = this.schemas.mirror.safeParse(JSON.parse(row.mirror));
      return parsed.success ? { mirror: parsed.data, receivedAt: row.received_at } : null;
    } catch {
      return null;
    }
  }

  /** His change, for the extension's next tick; one still waiting for the same thing is replaced. */
  queue(change: C, at: number): Queued<C> {
    const parsed = this.schemas.change.parse(change);
    const target = this.targetOf(parsed);
    this.db.prepare(`DELETE FROM ${this.tables.changes} WHERE target = ?`).run(target);
    const count = Number(
      (this.db.prepare(`SELECT COUNT(*) AS n FROM ${this.tables.changes}`).get() as { n: number }).n,
    );
    if (count >= MIRROR_CHANGES_MAX)
      fail('rate_limit', 'Too many changes wait for the browser. Open your browser first.');
    const queued = { id: this.newId(), at, change: parsed };
    this.db
      .prepare(`INSERT INTO ${this.tables.changes} (id, at, target, change) VALUES (?, ?, ?, ?)`)
      .run(queued.id, at, target, JSON.stringify(parsed));
    return queued;
  }

  pending(): Queued<C>[] {
    const rows = this.db.prepare(`SELECT id, at, change FROM ${this.tables.changes} ORDER BY at, id`).all() as {
      id: string;
      at: number;
      change: string;
    }[];
    const out: Queued<C>[] = [];
    for (const row of rows) {
      const parsed = this.schemas.change.safeParse(JSON.parse(row.change));
      if (parsed.success) out.push({ id: row.id, at: row.at, change: parsed.data });
    }
    return out;
  }

  /** The extension made these (or could not): they wait no more. */
  ack(ids: string[]): void {
    const remove = this.db.prepare(`DELETE FROM ${this.tables.changes} WHERE id = ?`);
    for (const id of ids) remove.run(id);
  }

  /** Changes the extension could not make, with its words, the newest kept. */
  fail(items: { id: string; message: string }[], at: number): void {
    const add = this.db.prepare(`INSERT OR REPLACE INTO ${this.tables.failed} (id, at, message) VALUES (?, ?, ?)`);
    for (const item of items) add.run(item.id, at, item.message.slice(0, 300));
    this.db
      .prepare(
        `DELETE FROM ${this.tables.failed} WHERE id NOT IN (SELECT id FROM ${this.tables.failed} ORDER BY at DESC, id LIMIT ?)`,
      )
      .run(FAILED_KEPT);
    this.ack(items.map(item => item.id));
  }

  failed(): { at: number; message: string }[] {
    return this.db
      .prepare(`SELECT at, message FROM ${this.tables.failed} ORDER BY at DESC, id LIMIT ?`)
      .all(FAILED_KEPT) as { at: number; message: string }[];
  }

  /** What the window reads: the picture, what waits, and what failed. */
  read() {
    const kept = this.mirror();
    return {
      ok: true as const,
      mirror: kept?.mirror ?? null,
      receivedAt: kept?.receivedAt ?? null,
      pending: this.pending(),
      failed: this.failed(),
    };
  }

  /** The extension's tick: keeps its picture, forgets what it made, keeps what it could not, and hands it the rest. */
  push(request: { mirror: M | null; ack: string[]; failed: { id: string; message: string }[] }, now: number) {
    if (request.mirror) this.putMirror(request.mirror, now);
    this.ack(request.ack);
    if (request.failed.length) this.fail(request.failed, now);
    return { ok: true as const, changes: this.pending() };
  }
}

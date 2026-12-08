import type { DatabaseSync } from 'node:sqlite';
import { connectionsChangeSchema, connectionsMirrorSchema, MIRROR_CHANGES_MAX } from '@protocol';
import type { ConnectionsChange, ConnectionsMirror, QueuedConnectionsChange } from '@protocol';
import { fail } from '../errors';

// The last failures the extension told of, for the app to show
const FAILED_KEPT = 10;

/** What a change is about: a newer change to the same thing replaces one still waiting. */
export function targetOf(change: ConnectionsChange): string {
  switch (change.kind) {
    case 'connector-add': {
      const url = new URL(change.url);
      return `add:${url.origin}${url.pathname}`;
    }
    case 'connector-enabled':
      return `enabled:${change.id}`;
    case 'connector-remove':
      return `remove:${change.id}`;
    case 'tool-policy':
      return `tool:${change.id}:${change.tool}`;
    case 'calendar':
      return 'calendar';
    case 'obsidian':
      return 'obsidian';
  }
}

/**
 * The extension's connections as it last sent them, his changes from the app's Connections view that it has not made
 * yet, and the ones it could not make (docs/desktop-port.md §3, connections). In ava.db. Never a token or a secret
 * address: the picture carries a connector's host and whether an iCal address is saved, nothing more.
 */
export class ConnectionsStore {
  constructor(
    private readonly db: DatabaseSync,
    private readonly newId: () => string = () => crypto.randomUUID(),
  ) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS connections_mirror (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        mirror TEXT NOT NULL,
        received_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS connections_changes (
        id TEXT PRIMARY KEY,
        at INTEGER NOT NULL,
        target TEXT NOT NULL,
        change TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS connections_failed (
        id TEXT PRIMARY KEY,
        at INTEGER NOT NULL,
        message TEXT NOT NULL
      );
    `);
  }

  putMirror(mirror: ConnectionsMirror, at: number): void {
    this.db
      .prepare(
        'INSERT INTO connections_mirror (id, mirror, received_at) VALUES (1, ?, ?) ON CONFLICT (id) DO UPDATE SET mirror = excluded.mirror, received_at = excluded.received_at',
      )
      .run(JSON.stringify(mirror), at);
  }

  /** The last picture, or null (none yet, or one this version cannot read). */
  mirror(): { mirror: ConnectionsMirror; receivedAt: number } | null {
    const row = this.db.prepare('SELECT mirror, received_at FROM connections_mirror WHERE id = 1').get() as
      { mirror: string; received_at: number } | undefined;
    if (!row) return null;
    try {
      const parsed = connectionsMirrorSchema.safeParse(JSON.parse(row.mirror));
      return parsed.success ? { mirror: parsed.data, receivedAt: row.received_at } : null;
    } catch {
      return null;
    }
  }

  /**
   * His change, for the extension's next tick. One still waiting for the same thing is replaced; the calendar's and
   * the vault's are merged, so a later toggle keeps an earlier one's other fields.
   */
  /** The change as it would wait: a calendar or vault change merged into one still waiting for the same thing. */
  merged(change: ConnectionsChange): ConnectionsChange {
    const parsed = connectionsChangeSchema.parse(change);
    if (parsed.kind !== 'calendar' && parsed.kind !== 'obsidian') return parsed;
    const waiting = this.pending().find(item => targetOf(item.change) === targetOf(parsed));
    return waiting && waiting.change.kind === parsed.kind
      ? connectionsChangeSchema.parse({ ...waiting.change, ...stripUndefined(parsed) })
      : parsed;
  }

  queue(change: ConnectionsChange, at: number): QueuedConnectionsChange {
    const parsed = this.merged(change);
    const target = targetOf(parsed);
    this.db.prepare('DELETE FROM connections_changes WHERE target = ?').run(target);
    const count = Number((this.db.prepare('SELECT COUNT(*) AS n FROM connections_changes').get() as { n: number }).n);
    if (count >= MIRROR_CHANGES_MAX)
      fail('rate_limit', 'Too many changes wait for the browser. Open your browser first.');
    const queued = { id: this.newId(), at, change: parsed };
    this.db
      .prepare('INSERT INTO connections_changes (id, at, target, change) VALUES (?, ?, ?, ?)')
      .run(queued.id, at, target, JSON.stringify(parsed));
    return queued;
  }

  pending(): QueuedConnectionsChange[] {
    const rows = this.db.prepare('SELECT id, at, change FROM connections_changes ORDER BY at, id').all() as {
      id: string;
      at: number;
      change: string;
    }[];
    const out: QueuedConnectionsChange[] = [];
    for (const row of rows) {
      const parsed = connectionsChangeSchema.safeParse(JSON.parse(row.change));
      if (parsed.success) out.push({ id: row.id, at: row.at, change: parsed.data });
    }
    return out;
  }

  /** The extension made these (or could not): they wait no more. */
  ack(ids: string[]): void {
    const remove = this.db.prepare('DELETE FROM connections_changes WHERE id = ?');
    for (const id of ids) remove.run(id);
  }

  /** Changes the extension could not make, with its words, the newest kept. */
  fail(items: { id: string; message: string }[], at: number): void {
    const add = this.db.prepare('INSERT OR REPLACE INTO connections_failed (id, at, message) VALUES (?, ?, ?)');
    for (const item of items) add.run(item.id, at, item.message.slice(0, 300));
    this.db
      .prepare(
        'DELETE FROM connections_failed WHERE id NOT IN (SELECT id FROM connections_failed ORDER BY at DESC, id LIMIT ?)',
      )
      .run(FAILED_KEPT);
    this.ack(items.map(item => item.id));
  }

  failed(): { at: number; message: string }[] {
    return this.db
      .prepare('SELECT at, message FROM connections_failed ORDER BY at DESC, id LIMIT ?')
      .all(FAILED_KEPT) as { at: number; message: string }[];
  }
}

function stripUndefined<T extends object>(value: T): Partial<T> {
  return Object.fromEntries(Object.entries(value).filter(([, item]) => item !== undefined)) as Partial<T>;
}

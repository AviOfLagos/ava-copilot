import type { DatabaseSync } from 'node:sqlite';
import { MIRROR_CHANGES_MAX, workspacesChangeSchema, workspacesMirrorSchema } from '@protocol';
import type { QueuedWorkspacesChange, WorkspacesChange, WorkspacesMirror } from '@protocol';
import { fail } from '../errors';

// The last failures the extension told of, for the app to show
const FAILED_KEPT = 10;

/** What a change is about: a newer change to the same thing replaces one still waiting. */
export function targetOf(change: WorkspacesChange): string {
  switch (change.kind) {
    case 'workspace-edit':
      return `edit:${change.id}`;
    case 'workspace-default':
      return 'default';
    case 'item-move':
      return `item:${change.ref.kind}:${change.ref.id}`;
    case 'offer-accept':
    case 'offer-dismiss':
      return `offer:${change.offerId}`;
    case 'move-undo':
      return `undo:${change.moveId}`;
    case 'product-save':
      return `product:${change.workspaceId}`;
    case 'growth-read':
      return `growth:${change.workspaceId}`;
    // The audience builder's changes are each his own click (settings are partial, answers are per item): none may
    // replace another, so only the very same change is one target
    case 'audience-settings':
    case 'audience-profile':
    case 'audience-answer':
    case 'audience-stop':
    case 'audience-start':
    case 'audience-style-reset':
    case 'audience-dne':
    case 'audience-add':
    case 'audience-handoff':
      return `audience:${JSON.stringify(change)}`;
  }
}

/**
 * The extension's workspaces, product profiles and growth numbers as it last sent them, his changes from the app it
 * has not made yet, and the ones it could not make (docs/desktop-port.md §3, wave 2). In ava.db. Never a token: the
 * picture says only whether a product's API token is saved in the browser.
 */
export class WorkspacesStore {
  constructor(
    private readonly db: DatabaseSync,
    private readonly newId: () => string = () => crypto.randomUUID(),
  ) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS workspaces_mirror (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        mirror TEXT NOT NULL,
        received_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS workspaces_changes (
        id TEXT PRIMARY KEY,
        at INTEGER NOT NULL,
        target TEXT NOT NULL,
        change TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS workspaces_failed (
        id TEXT PRIMARY KEY,
        at INTEGER NOT NULL,
        message TEXT NOT NULL
      );
    `);
  }

  putMirror(mirror: WorkspacesMirror, at: number): void {
    this.db
      .prepare(
        'INSERT INTO workspaces_mirror (id, mirror, received_at) VALUES (1, ?, ?) ON CONFLICT (id) DO UPDATE SET mirror = excluded.mirror, received_at = excluded.received_at',
      )
      .run(JSON.stringify(mirror), at);
  }

  /** The last picture, or null (none yet, or one this version cannot read). */
  mirror(): { mirror: WorkspacesMirror; receivedAt: number } | null {
    const row = this.db.prepare('SELECT mirror, received_at FROM workspaces_mirror WHERE id = 1').get() as
      { mirror: string; received_at: number } | undefined;
    if (!row) return null;
    try {
      const parsed = workspacesMirrorSchema.safeParse(JSON.parse(row.mirror));
      return parsed.success ? { mirror: parsed.data, receivedAt: row.received_at } : null;
    } catch {
      return null;
    }
  }

  /** His change, for the extension's next tick. One still waiting for the same thing is replaced. */
  queue(change: WorkspacesChange, at: number): QueuedWorkspacesChange {
    const parsed = workspacesChangeSchema.parse(change);
    const target = targetOf(parsed);
    this.db.prepare('DELETE FROM workspaces_changes WHERE target = ?').run(target);
    const count = Number((this.db.prepare('SELECT COUNT(*) AS n FROM workspaces_changes').get() as { n: number }).n);
    if (count >= MIRROR_CHANGES_MAX)
      fail('rate_limit', 'Too many changes wait for the browser. Open your browser first.');
    const queued = { id: this.newId(), at, change: parsed };
    this.db
      .prepare('INSERT INTO workspaces_changes (id, at, target, change) VALUES (?, ?, ?, ?)')
      .run(queued.id, at, target, JSON.stringify(parsed));
    return queued;
  }

  pending(): QueuedWorkspacesChange[] {
    const rows = this.db.prepare('SELECT id, at, change FROM workspaces_changes ORDER BY at, id').all() as {
      id: string;
      at: number;
      change: string;
    }[];
    const out: QueuedWorkspacesChange[] = [];
    for (const row of rows) {
      const parsed = workspacesChangeSchema.safeParse(JSON.parse(row.change));
      if (parsed.success) out.push({ id: row.id, at: row.at, change: parsed.data });
    }
    return out;
  }

  /** The extension made these (or could not): they wait no more. */
  ack(ids: string[]): void {
    const remove = this.db.prepare('DELETE FROM workspaces_changes WHERE id = ?');
    for (const id of ids) remove.run(id);
  }

  /** Changes the extension could not make, with its words, the newest kept. */
  fail(items: { id: string; message: string }[], at: number): void {
    const add = this.db.prepare('INSERT OR REPLACE INTO workspaces_failed (id, at, message) VALUES (?, ?, ?)');
    for (const item of items) add.run(item.id, at, item.message.slice(0, 300));
    this.db
      .prepare(
        'DELETE FROM workspaces_failed WHERE id NOT IN (SELECT id FROM workspaces_failed ORDER BY at DESC, id LIMIT ?)',
      )
      .run(FAILED_KEPT);
    this.ack(items.map(item => item.id));
  }

  failed(): { at: number; message: string }[] {
    return this.db
      .prepare('SELECT at, message FROM workspaces_failed ORDER BY at DESC, id LIMIT ?')
      .all(FAILED_KEPT) as { at: number; message: string }[];
  }
}

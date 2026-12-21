import type { DatabaseSync } from 'node:sqlite';
import { BRAIN_DATA_EDITS_MAX, BRAIN_DATA_KIND_MAX } from '@protocol';
import type { BRAIN_INBOX_EDIT_STATUSES, BRAIN_TASK_EDIT_STATUSES } from '@protocol';
import type { BrainDataChangesRequest, BrainDataEdit, BrainDataItem, BrainDataKind, BrainOwnDoc } from '@protocol';
import { fail } from '../errors';

/**
 * His knowledge, people, tasks and Inbox in Ava Brain's store (docs/desktop-app.md §7.9, D7d): copied from the
 * extension on his click, so Ava answers about them with Chrome quit. In ava.db beside the conversations. Never a key.
 *
 * An import replaces what the previous import brought, kind by kind. Tasks Ava adds here (`source = 'ava'`) are hers
 * and stay; the imported ones are the extension's, and only change there.
 *
 * After the first import the extension keeps them current on its tick (`applyChanges`: what changed, and the ids it
 * still has). His edits in the Ava window on an imported item (`requestEdit`) show at once here, wait in `data_edits`
 * until the extension takes them (`takeEdits`) and applies them through its own stores, and come back as a change.
 */

export type DataSource = 'import' | 'ava';

export interface DataItem extends BrainDataItem {
  kind: BrainDataKind;
  source: DataSource;
  // Where it is, his move from the app on top (#429): none (or left out) is General
  workspaceIds?: string[];
}

// What one search or list gives the model
export const DATA_RESULTS_MAX = 8;
// A found item's text is cut to this, so a few items fit in a turn
export const DATA_SNIPPET_CHARS = 1500;
export const TASK_STATUSES = ['todo', 'doing', 'done'] as const;
// The browser makes a move he handed it on its next tick; after this, its copy is what stands (#429)
export const PLACE_GRACE_MS = 10 * 60_000;
// How long one of Ava's own tasks lives past its due day, and past its last change, before it expires (#460)
export const TASK_EXPIRY_GRACE_MS = 7 * 24 * 60 * 60_000;

/**
 * When an open task of Ava's expires: a week after its due day (YYYY-MM-DD) ended and a week after it last changed.
 * One with no due date, or a due in other words ("Friday"), never expires.
 */
export function taskExpiresAt(item: Pick<DataItem, 'facts' | 'updatedAt'>): number | null {
  const match = item.facts.due?.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!match) return null;
  const dueEnd = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]) + 1).getTime();
  return Math.max(dueEnd, item.updatedAt) + TASK_EXPIRY_GRACE_MS;
}

/** A title as compared: lower case, punctuation and extra spaces gone. */
export const taskTitleKey = (title: string): string =>
  title
    .normalize('NFKC')
    .toLowerCase()
    .replace(/['’`]/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();

const IMPORTED_AT = (kind: BrainDataKind) => `data-imported-at:${kind}`;
// The import whose parts wait aside, and the last one swapped in
const STAGING = (kind: BrainDataKind) => `data-staging:${kind}`;
const DONE = (kind: BrainDataKind) => `data-import-done:${kind}`;

export class DataStore {
  constructor(
    private readonly db: DatabaseSync,
    private readonly newId: () => string = () => crypto.randomUUID(),
  ) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS data_items (
        kind TEXT NOT NULL CHECK (kind IN ('knowledge', 'people', 'tasks', 'inbox')),
        id TEXT NOT NULL,
        source TEXT NOT NULL CHECK (source IN ('import', 'ava')),
        title TEXT NOT NULL,
        text TEXT NOT NULL,
        facts TEXT NOT NULL,
        aliases TEXT NOT NULL,
        updated_at INTEGER NOT NULL,
        PRIMARY KEY (kind, id)
      );
      CREATE INDEX IF NOT EXISTS data_items_recent ON data_items (kind, updated_at);
      CREATE TABLE IF NOT EXISTS data_staged (
        kind TEXT NOT NULL,
        id TEXT NOT NULL,
        title TEXT NOT NULL,
        text TEXT NOT NULL,
        facts TEXT NOT NULL,
        aliases TEXT NOT NULL,
        updated_at INTEGER NOT NULL,
        PRIMARY KEY (kind, id)
      );
      CREATE TABLE IF NOT EXISTS data_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS data_edits (
        id TEXT PRIMARY KEY,
        kind TEXT NOT NULL CHECK (kind IN ('tasks', 'inbox')),
        item_id TEXT NOT NULL,
        status TEXT NOT NULL,
        before TEXT NOT NULL,
        at INTEGER NOT NULL,
        UNIQUE (kind, item_id)
      );
      -- Where he put an item from the app (#429): on top of where the import says it is
      CREATE TABLE IF NOT EXISTS data_places (
        kind TEXT NOT NULL,
        item_id TEXT NOT NULL,
        workspaces TEXT NOT NULL,
        -- 1: the browser was asked to make the same move, so its next copy of the item carries it
        handed INTEGER NOT NULL,
        at INTEGER NOT NULL,
        PRIMARY KEY (kind, item_id)
      );
    `);
    // The workspaces each item belongs to (#429). A database from before has none: everything opens in General
    for (const table of ['data_items', 'data_staged']) {
      const columns = db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[];
      if (!columns.some(column => column.name === 'workspaces')) {
        db.exec(`ALTER TABLE ${table} ADD COLUMN workspaces TEXT NOT NULL DEFAULT '[]'`);
        // Once, as the column comes: Ava's own tasks for a WhatsApp group kept their workspace in their facts
        if (table === 'data_items') {
          db.exec(`
            UPDATE data_items SET workspaces = json_array(json_extract(facts, '$.workspaceId'))
            WHERE source = 'ava' AND json_type(facts, '$.workspaceId') = 'text' AND json_extract(facts, '$.workspaceId') != ''
          `);
        }
      }
    }
  }

  // When the extension last kept the data current (in memory: a restart waits for its next tick)
  private lastSync: number | null = null;

  /**
   * One part of an import. Parts wait aside under their import's id; the last one swaps them in for what the last
   * import brought, in one transaction, so an import that stops half way leaves the earlier one as it was. A part of
   * an import that is not the one waiting is refused; a last part sent again (its reply was lost) changes nothing.
   * Returns how many of this kind are waiting, or, after the last part, how many were imported.
   */
  importPart(
    part: { kind: BrainDataKind; importId: string; first: boolean; last: boolean; items: readonly BrainDataItem[] },
    at: number,
  ): number {
    const { kind, importId, first, last, items } = part;
    if (this.meta(DONE(kind)) === importId) return this.imported(kind);
    this.db.exec('BEGIN');
    try {
      if (first) {
        this.db.prepare('DELETE FROM data_staged WHERE kind = ?').run(kind);
        this.setMeta(STAGING(kind), importId);
      } else if (this.meta(STAGING(kind)) !== importId) {
        fail('invalid', 'That import was interrupted: click Import into Ava Brain again.');
      }
      const put = this.db.prepare(
        `INSERT INTO data_staged (kind, id, title, text, facts, aliases, updated_at, workspaces)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (kind, id) DO UPDATE SET title = excluded.title, text = excluded.text, facts = excluded.facts,
           aliases = excluded.aliases, updated_at = excluded.updated_at, workspaces = excluded.workspaces`,
      );
      for (const item of items) {
        put.run(
          kind,
          item.id,
          item.title,
          item.text,
          JSON.stringify(item.facts),
          JSON.stringify(item.aliases),
          item.updatedAt,
          JSON.stringify(item.workspaceIds ?? []),
        );
      }
      const waiting = this.staged(kind);
      if (waiting > BRAIN_DATA_KIND_MAX) {
        fail('invalid', `More than ${BRAIN_DATA_KIND_MAX} ${kind} items: the newest ones are enough.`);
      }
      if (last) {
        this.db.prepare("DELETE FROM data_items WHERE kind = ? AND source = 'import'").run(kind);
        // Ava's own tasks keep their place: an imported id that is hers is left out
        this.db
          .prepare(
            `INSERT INTO data_items (kind, id, source, title, text, facts, aliases, updated_at, workspaces)
             SELECT kind, id, 'import', title, text, facts, aliases, updated_at, workspaces FROM data_staged WHERE kind = ?
             ON CONFLICT (kind, id) DO NOTHING`,
          )
          .run(kind);
        const copies = this.db
          .prepare('SELECT id, updated_at AS updatedAt FROM data_staged WHERE kind = ?')
          .all(kind) as {
          id: string;
          updatedAt: number;
        }[];
        this.settlePlaces(kind, copies, at);
        this.db.prepare('DELETE FROM data_staged WHERE kind = ?').run(kind);
        this.reapplyEdits(kind);
        this.setMeta(DONE(kind), importId);
        this.setMeta(IMPORTED_AT(kind), String(at));
      }
      this.db.exec('COMMIT');
      return last ? this.imported(kind) : waiting;
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  private staged(kind: BrainDataKind): number {
    return Number(
      (this.db.prepare('SELECT COUNT(*) AS n FROM data_staged WHERE kind = ?').get(kind) as { n: number }).n,
    );
  }

  private imported(kind: BrainDataKind): number {
    return Number(
      (
        this.db.prepare("SELECT COUNT(*) AS n FROM data_items WHERE kind = ? AND source = 'import'").get(kind) as {
          n: number;
        }
      ).n,
    );
  }

  private meta(key: string): string | null {
    const row = this.db.prepare('SELECT value FROM data_meta WHERE key = ?').get(key) as { value: string } | undefined;
    return row?.value ?? null;
  }

  private setMeta(key: string, value: string): void {
    this.db
      .prepare(
        'INSERT INTO data_meta (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value',
      )
      .run(key, value);
  }

  count(kind: BrainDataKind): number {
    return Number(
      (this.db.prepare('SELECT COUNT(*) AS n FROM data_items WHERE kind = ?').get(kind) as { n: number }).n,
    );
  }

  /** When he last imported this kind (null: never). */
  importedAt(kind: BrainDataKind): number | null {
    const row = this.db.prepare('SELECT value FROM data_meta WHERE key = ?').get(IMPORTED_AT(kind)) as
      { value: string } | undefined;
    return row ? Number(row.value) : null;
  }

  /**
   * Items of a kind whose title, text or other names hold the words of `query`, the ones holding more words first,
   * then the newest. An empty query gives the newest.
   */
  search(
    kind: BrainDataKind,
    query: string,
    limit = DATA_RESULTS_MAX,
    where?: (item: DataItem) => boolean,
  ): DataItem[] {
    const words = query
      .toLowerCase()
      .split(/[^\p{L}\p{N}@.+_-]+/u)
      .filter(word => word.length > 1)
      .slice(0, 8);
    const rows = this.db
      .prepare(`${SELECT_ITEMS} WHERE d.kind = ? ORDER BY d.updated_at DESC`)
      .all(kind) as unknown as Row[];
    const scored = rows
      .map(row => toItem(row))
      .filter(item => !where || where(item))
      .map(item => {
        const haystack = `${item.title}\n${item.aliases.join('\n')}\n${item.text}`.toLowerCase();
        return { item, score: words.filter(word => haystack.includes(word)).length };
      })
      .filter(entry => !words.length || entry.score > 0);
    // A stable sort keeps the newest first among equal scores
    scored.sort((a, b) => b.score - a.score);
    return scored.slice(0, limit).map(entry => entry.item);
  }

  get(kind: BrainDataKind, id: string): DataItem | null {
    const row = this.db.prepare(`${SELECT_ITEMS} WHERE d.kind = ? AND d.id = ?`).get(kind, id) as Row | undefined;
    return row ? toItem(row) : null;
  }

  /**
   * Knowledge Ava Brain read itself (files, folders, links he added in the app): hers, so an import or the
   * extension's tick never touches it. Written or replaced by id.
   */
  putOwnKnowledge(items: readonly BrainDataItem[]): void {
    const put = this.db.prepare(
      `INSERT INTO data_items (kind, id, source, title, text, facts, aliases, updated_at)
       VALUES ('knowledge', ?, 'ava', ?, ?, ?, ?, ?)
       ON CONFLICT (kind, id) DO UPDATE SET title = excluded.title, text = excluded.text, facts = excluded.facts,
         aliases = excluded.aliases, updated_at = excluded.updated_at
       WHERE data_items.source = 'ava'`,
    );
    this.db.exec('BEGIN');
    try {
      for (const item of items) {
        put.run(
          item.id,
          item.title,
          item.text,
          JSON.stringify(item.facts),
          JSON.stringify(item.aliases),
          item.updatedAt,
        );
      }
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  /** Removes Ava's own knowledge items whose ids start with `prefix`. Returns how many. */
  /**
   * Ava's own knowledge as documents (a file or page, its parts joined), for the extension: the newest
   * `max`, and whether that is all of them.
   */
  ownKnowledgeDocs(max: number): { docs: BrainOwnDoc[]; complete: boolean } {
    const rows = this.db
      .prepare(
        `SELECT id, title, facts, aliases, updated_at, length(text) AS size FROM data_items
         WHERE kind = 'knowledge' AND source = 'ava' ORDER BY id`,
      )
      .all() as unknown as {
      id: string;
      title: string;
      facts: string;
      aliases: string;
      updated_at: number;
      size: number;
    }[];
    const byKey = new Map<string, Omit<BrainOwnDoc, 'version'> & { at: number; parts: number; size: number }>();
    for (const row of rows) {
      const key = ownDocKey(row.id);
      const seen = byKey.get(key);
      if (seen) {
        seen.parts += 1;
        seen.size += row.size;
        seen.at = Math.max(seen.at, row.updated_at);
        continue;
      }
      const facts = JSON.parse(row.facts) as Record<string, string>;
      const from = facts.from === 'link' ? 'link' : 'file';
      byKey.set(key, {
        key,
        title: ((JSON.parse(row.aliases) as string[])[0] ?? row.title).slice(0, 500),
        from,
        where: ((from === 'link' ? facts.url : facts.path) ?? '').slice(0, 2000),
        at: row.updated_at,
        parts: 1,
        size: row.size,
      });
    }
    const all = [...byKey.values()].sort((a, b) => b.at - a.at);
    return {
      docs: all.slice(0, max).map(({ key, title, from, where, at, parts, size }) => ({
        key,
        title,
        from,
        where,
        // A file changes with its time or its words; a page is read at every start, so only its words count
        version: from === 'link' ? `${parts}:${size}` : `${at}:${parts}:${size}`,
      })),
      complete: all.length <= max,
    };
  }

  /** One document's words: its parts in order, joined. */
  ownKnowledgeText(key: string, maxChars: number): string | null {
    const rows = this.db
      .prepare(`SELECT id, text FROM data_items WHERE kind = 'knowledge' AND source = 'ava' AND substr(id, 1, ?) = ?`)
      .all(key.length + 1, `${key}:`) as unknown as { id: string; text: string }[];
    if (!rows.length) return null;
    const part = (id: string) => Number(id.slice(id.lastIndexOf(':') + 1)) || 0;
    return rows
      .sort((a, b) => part(a.id) - part(b.id))
      .map(row => row.text)
      .join('\n\n')
      .slice(0, maxChars);
  }

  /** How many of Ava's own knowledge items start with the prefix (a source's). */
  countOwnKnowledge(prefix: string): number {
    return Number(
      (
        this.db
          .prepare(
            `SELECT COUNT(*) AS n FROM data_items WHERE kind = 'knowledge' AND source = 'ava' AND substr(id, 1, ?) = ?`,
          )
          .get(prefix.length, prefix) as { n: number }
      ).n,
    );
  }

  removeOwnKnowledge(prefix: string): number {
    return Number(
      this.db
        .prepare(`DELETE FROM data_items WHERE kind = 'knowledge' AND source = 'ava' AND substr(id, 1, ?) = ?`)
        .run(prefix.length, prefix).changes,
    );
  }

  /** A task or Inbox item of Ava's own (#434: what she did, what she needs), kept here as hers. */
  addOwn(kind: 'tasks' | 'inbox', title: string, text: string, facts: Record<string, string>, at: number): DataItem {
    const id = `ava-${this.newId()}`;
    this.db
      .prepare(
        `INSERT INTO data_items (kind, id, source, title, text, facts, aliases, updated_at, workspaces)
         VALUES (?, ?, 'ava', ?, ?, ?, '[]', ?, ?)`,
      )
      .run(
        kind,
        id,
        title,
        text,
        JSON.stringify(facts),
        at,
        JSON.stringify(facts.workspaceId ? [facts.workspaceId] : []),
      );
    return this.get(kind, id)!;
  }

  /** One of Ava's own items written again, and moved to the top. An imported one is the extension's. */
  updateOwn(
    kind: 'tasks' | 'inbox',
    id: string,
    change: { text?: string; facts?: Record<string, string> },
    at: number,
  ): DataItem {
    const item = this.get(kind, id);
    if (!item || item.source !== 'ava') fail('not_found', 'That is not one of Ava’s own.');
    this.db
      .prepare('UPDATE data_items SET text = ?, facts = ?, updated_at = ? WHERE kind = ? AND id = ?')
      .run(change.text ?? item.text, JSON.stringify(change.facts ?? item.facts), at, kind, id);
    return this.get(kind, id)!;
  }

  /** A task Ava adds for him, kept here as hers. */
  addTask(title: string, notes: string, due: string | null, at: number, extra: Record<string, string> = {}): DataItem {
    const id = `ava-${this.newId()}`;
    // `extra`: where it belongs (a WhatsApp group's workspace); never overrides its status or due
    const facts: Record<string, string> = { ...extra, status: 'todo', ...(due ? { due } : {}) };
    this.db
      .prepare(
        `INSERT INTO data_items (kind, id, source, title, text, facts, aliases, updated_at, workspaces)
         VALUES ('tasks', ?, 'ava', ?, ?, ?, '[]', ?, ?)`,
      )
      .run(id, title, notes, JSON.stringify(facts), at, JSON.stringify(extra.workspaceId ? [extra.workspaceId] : []));
    return this.get('tasks', id)!;
  }

  /**
   * One of Ava's own tasks with the same title in the same place (workspaceId, none: General), the latest first: an
   * open one before a closed one. What a recurring job adds again finds the one already there (#460); a different due
   * date (YYYY-MM-DD on both) is a different task.
   */
  findOwnTask(title: string, workspaceId: string | null, due: string | null = null): DataItem | null {
    const key = taskTitleKey(title);
    if (!key) return null;
    // Two dates are two tasks: this week's report and next week's
    const dated = (value: string | null | undefined) => value?.match(/^\d{4}-\d{2}-\d{2}/)?.[0] ?? null;
    const same = this.list('tasks').filter(
      item =>
        item.source === 'ava' &&
        taskTitleKey(item.title) === key &&
        (item.facts.workspaceId ?? null) === (workspaceId ?? null) &&
        (!dated(due) || !dated(item.facts.due) || dated(due) === dated(item.facts.due)),
    );
    return same.find(item => item.facts.status !== 'done') ?? same[0] ?? null;
  }

  /**
   * Ava's own open tasks whose time passed (taskExpiresAt) are dropped as expired: done with, "dropped" and "expired",
   * so the app says so and he can reopen one. The browser's tasks expire on his board there. Returns how many.
   */
  expireTasks(at: number): number {
    const expired = this.list('tasks').filter(item => {
      if (item.source !== 'ava' || item.facts.status === 'done') return false;
      const end = taskExpiresAt(item);
      return end !== null && end <= at;
    });
    const put = this.db.prepare("UPDATE data_items SET facts = ?, updated_at = ? WHERE kind = 'tasks' AND id = ?");
    for (const item of expired) {
      const facts = { ...item.facts, status: 'done', dropped: 'yes', expired: 'yes', doneOn: day(at) };
      put.run(JSON.stringify(facts), at, item.id);
    }
    return expired.length;
  }

  /**
   * What changed in the extension since its last tick: each item written as the extension has it (an id that is one of
   * Ava's own is left alone), and, with `keep`, every imported item it no longer has removed. A pending edit of his
   * stays on top of the item until the extension took it. Returns how many imported items of this kind there are.
   */
  applyChanges(change: BrainDataChangesRequest, at: number): number {
    const { kind, items, keep } = change;
    this.db.exec('BEGIN');
    try {
      const put = this.db.prepare(
        `INSERT INTO data_items (kind, id, source, title, text, facts, aliases, updated_at, workspaces)
         VALUES (?, ?, 'import', ?, ?, ?, ?, ?, ?)
         ON CONFLICT (kind, id) DO UPDATE SET title = excluded.title, text = excluded.text, facts = excluded.facts,
           aliases = excluded.aliases, updated_at = excluded.updated_at, workspaces = excluded.workspaces
         WHERE data_items.source = 'import'`,
      );
      for (const item of items) {
        put.run(
          kind,
          item.id,
          item.title,
          item.text,
          JSON.stringify(item.facts),
          JSON.stringify(item.aliases),
          item.updatedAt,
          JSON.stringify(item.workspaceIds ?? []),
        );
        const edit = this.editOf(kind, item.id);
        if (edit && item.updatedAt > edit.at) {
          // Changed in the browser after his edit here: the newer one stands, and the edit is not handed over
          this.db.prepare('DELETE FROM data_edits WHERE id = ?').run(edit.id);
        } else if (edit) {
          // The extension's copy is the one to go back to if it refuses the edit
          this.db.prepare('UPDATE data_edits SET before = ? WHERE id = ?').run(JSON.stringify(item.facts), edit.id);
          this.writeFacts(kind, item.id, editedFacts(kind, item.facts, edit.status, edit.at));
        }
      }
      if (keep) {
        const ids = JSON.stringify(keep);
        this.db
          .prepare(
            `DELETE FROM data_items WHERE kind = ? AND source = 'import' AND id NOT IN (SELECT value FROM json_each(?))`,
          )
          .run(kind, ids);
      }
      // As an import does, only the newest are kept
      this.db
        .prepare(
          `DELETE FROM data_items WHERE kind = ? AND source = 'import' AND id NOT IN (
             SELECT id FROM data_items WHERE kind = ? AND source = 'import' ORDER BY updated_at DESC LIMIT ?)`,
        )
        .run(kind, kind, BRAIN_DATA_KIND_MAX);
      // An edit of an item no longer here has nothing to wait for
      this.db
        .prepare(`DELETE FROM data_edits WHERE kind = ? AND item_id NOT IN (SELECT id FROM data_items WHERE kind = ?)`)
        .run(kind, kind);
      this.settlePlaces(kind, items, at);
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
    this.lastSync = at;
    return this.imported(kind);
  }

  /**
   * The extension takes his edits: the ones it applied last time are dropped, a refused one puts the extension's copy
   * back. Gives the edits still waiting, oldest first, and whether he ever imported (before that it sends nothing).
   */
  takeEdits(
    done: readonly { id: string; applied: boolean }[],
    at: number,
  ): { imported: boolean; edits: BrainDataEdit[] } {
    this.db.exec('BEGIN');
    try {
      for (const entry of done) {
        const row = this.db.prepare('SELECT * FROM data_edits WHERE id = ?').get(entry.id) as EditRow | undefined;
        if (!row) continue;
        if (!entry.applied) this.writeFacts(row.kind, row.item_id, JSON.parse(row.before) as Record<string, string>);
        this.db.prepare('DELETE FROM data_edits WHERE id = ?').run(entry.id);
      }
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
    const rows = this.db
      .prepare('SELECT * FROM data_edits ORDER BY at, id LIMIT ?')
      .all(BRAIN_DATA_EDITS_MAX) as unknown as EditRow[];
    const imported = Boolean(
      this.db.prepare("SELECT 1 AS yes FROM data_meta WHERE key LIKE 'data-imported-at:%' LIMIT 1").get(),
    );
    // Kept current only once there is something to keep current
    if (imported) this.lastSync = at;
    return {
      imported,
      edits: rows.map(
        row => ({ id: row.id, kind: row.kind, itemId: row.item_id, status: row.status, at: row.at }) as BrainDataEdit,
      ),
    };
  }

  /** Whether the extension kept the data current lately (its tick is every few seconds while paired). */
  live(at: number): boolean {
    return this.lastSync !== null && at - this.lastSync < LIVE_MS;
  }

  /**
   * His edit in the Ava window. One of Ava's own tasks changes here and now; an imported item shows the edit at once
   * and waits for the extension, which applies it on its board or Inbox. A later edit of the same item replaces one
   * still waiting.
   */
  requestEdit(
    edit: { kind: 'tasks'; status: TaskEditStatus } | { kind: 'inbox'; status: InboxEditStatus },
    itemId: string,
    at: number,
  ): DataItem {
    const { kind, status } = edit;
    const item = this.get(kind, itemId);
    if (!item) fail('not_found', kind === 'tasks' ? 'That task is gone.' : 'That Inbox item is gone.');
    if (kind === 'inbox' && status === 'done' && item.facts.kind === 'approval' && item.facts.status !== 'done') {
      // Marking it done would leave what waits on his answer waiting: he approves or declines it in the browser
      fail('invalid', 'An approval is answered in the browser’s Inbox: Approve or Decline it there.');
    }
    if (item.source === 'ava') {
      // Hers (a task, or a need in the Inbox, #434): changed here at once, nothing for the extension to take
      this.db
        .prepare('UPDATE data_items SET facts = ?, updated_at = ? WHERE kind = ? AND id = ?')
        .run(JSON.stringify(editedFacts(kind, item.facts, status, at)), at, kind, itemId);
      return this.get(kind, itemId)!;
    }
    this.db.exec('BEGIN');
    try {
      const waiting = this.editOf(kind, itemId);
      // The extension's copy, not the look of an edit still waiting
      const before = waiting ? waiting.before : JSON.stringify(item.facts);
      this.db.prepare('DELETE FROM data_edits WHERE kind = ? AND item_id = ?').run(kind, itemId);
      this.db
        .prepare('INSERT INTO data_edits (id, kind, item_id, status, before, at) VALUES (?, ?, ?, ?, ?, ?)')
        .run(`ed-${this.newId()}`, kind, itemId, status, before, at);
      this.writeFacts(kind, itemId, editedFacts(kind, JSON.parse(before) as Record<string, string>, status, at));
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
    return this.get(kind, itemId)!;
  }

  /** Whether an edit of his on this item waits for the extension. */
  pending(kind: BrainDataKind, itemId: string): boolean {
    return Boolean(this.editOf(kind, itemId));
  }

  /**
   * He put an item in other workspaces from the app (none: General). It shows there at once. `handed`: the browser was
   * asked to make the same move, so the place gives way once the browser's copy is newer than the move; otherwise
   * (a person, or back to General, which the browser has no move for) Ava Brain keeps it until he moves it again.
   */
  place(kind: BrainDataKind, id: string, workspaceIds: readonly string[], handed: boolean, at: number): DataItem {
    const item = this.get(kind, id);
    if (!item) fail('not_found', 'That is not in Ava Brain any more: the list may be out of date.');
    const ids = [...new Set(workspaceIds)];
    if (item.source === 'ava') {
      // Ava's own: the place is the item's own
      this.db
        .prepare('UPDATE data_items SET workspaces = ? WHERE kind = ? AND id = ?')
        .run(JSON.stringify(ids), kind, id);
      this.db.prepare('DELETE FROM data_places WHERE kind = ? AND item_id = ?').run(kind, id);
    } else {
      this.db
        .prepare(
          `INSERT INTO data_places (kind, item_id, workspaces, handed, at) VALUES (?, ?, ?, ?, ?)
           ON CONFLICT (kind, item_id) DO UPDATE SET workspaces = excluded.workspaces, handed = excluded.handed,
             at = excluded.at`,
        )
        .run(kind, id, JSON.stringify(ids), handed ? 1 : 0, at);
    }
    return this.get(kind, id)!;
  }

  /**
   * A place whose item is gone goes with it. A handed-over place gives way to a copy from the browser written after the
   * move (by the browser's own time, never a write here), or to any copy once the browser had time to make the move
   * (PLACE_GRACE_MS): if it refused, what the browser has is what stands.
   */
  private settlePlaces(kind: BrainDataKind, copies: readonly { id: string; updatedAt: number }[], at: number): void {
    this.db
      .prepare(`DELETE FROM data_places WHERE kind = ? AND item_id NOT IN (SELECT id FROM data_items WHERE kind = ?)`)
      .run(kind, kind);
    const settle = this.db.prepare(
      'DELETE FROM data_places WHERE kind = ? AND item_id = ? AND handed = 1 AND (at <= ? OR at <= ?)',
    );
    for (const copy of copies) settle.run(kind, copy.id, copy.updatedAt, at - PLACE_GRACE_MS);
  }

  /** Where the browser's copy says an item is (his place from the app left out): what the browser checks a move by. */
  browserPlace(kind: BrainDataKind, id: string): string[] {
    const row = this.db.prepare('SELECT workspaces FROM data_items WHERE kind = ? AND id = ?').get(kind, id) as
      { workspaces: string } | undefined;
    return row ? (JSON.parse(row.workspaces) as string[]) : [];
  }

  /** Every item of a kind, the newest first (the window's lists). */
  list(kind: BrainDataKind, limit = BRAIN_DATA_KIND_MAX * 2): DataItem[] {
    return (
      this.db
        .prepare(`${SELECT_ITEMS} WHERE d.kind = ? ORDER BY d.updated_at DESC, d.id LIMIT ?`)
        .all(kind, limit) as unknown as Row[]
    ).map(toItem);
  }

  private editOf(kind: BrainDataKind, itemId: string): EditRow | undefined {
    return this.db.prepare('SELECT * FROM data_edits WHERE kind = ? AND item_id = ?').get(kind, itemId) as
      EditRow | undefined;
  }

  private writeFacts(kind: BrainDataKind, itemId: string, facts: Record<string, string>): void {
    this.db
      .prepare('UPDATE data_items SET facts = ? WHERE kind = ? AND id = ?')
      .run(JSON.stringify(facts), kind, itemId);
  }

  /** After an import swapped a kind in, his waiting edits show again on top of it. */
  private reapplyEdits(kind: BrainDataKind): void {
    const rows = this.db.prepare('SELECT * FROM data_edits WHERE kind = ?').all(kind) as unknown as EditRow[];
    for (const row of rows) {
      const item = this.get(kind, row.item_id);
      if (!item || item.source !== 'import') {
        this.db.prepare('DELETE FROM data_edits WHERE id = ?').run(row.id);
        continue;
      }
      this.db.prepare('UPDATE data_edits SET before = ? WHERE id = ?').run(JSON.stringify(item.facts), row.id);
      this.writeFacts(kind, row.item_id, editedFacts(kind, item.facts, row.status, row.at));
    }
  }

  /** Moves one of Ava's own tasks; an imported one is the extension's, and changes there. */
  setTaskStatus(id: string, status: (typeof TASK_STATUSES)[number], at: number): DataItem {
    const task = this.get('tasks', id);
    if (!task) fail('not_found', 'There is no task with that id.');
    if (task.source !== 'ava') {
      fail('invalid', 'That task is on his task board in the browser: it changes there, not here.');
    }
    const facts: Record<string, string> = { ...task.facts, status };
    // Moved back to work: no longer dropped or expired (#460)
    if (status !== 'done') {
      delete facts.dropped;
      delete facts.expired;
    }
    this.db
      .prepare("UPDATE data_items SET facts = ?, updated_at = ? WHERE kind = 'tasks' AND id = ?")
      .run(JSON.stringify(facts), at, id);
    return this.get('tasks', id)!;
  }
}

type TaskEditStatus = (typeof BRAIN_TASK_EDIT_STATUSES)[number];
type InboxEditStatus = (typeof BRAIN_INBOX_EDIT_STATUSES)[number];

// The extension's tick is every few seconds; a minute without one is "not kept current"
const LIVE_MS = 60_000;

interface EditRow {
  id: string;
  kind: 'tasks' | 'inbox';
  item_id: string;
  status: string;
  before: string;
  at: number;
}

const day = (at: number) => new Date(at).toISOString().slice(0, 10);

/**
 * How an item looks with his edit on it, in the facts the import writes (brain-import.ts in the extension): a task
 * open is to do, done is done, dropped is done with "dropped"; an Inbox item takes the status.
 */
export function editedFacts(kind: BrainDataKind, facts: Record<string, string>, status: string, at: number) {
  if (kind === 'inbox') return { ...facts, status };
  const rest = { ...facts };
  delete rest.dropped;
  delete rest.doneOn;
  delete rest.expired;
  if (status === 'open') return { ...rest, status: 'todo' };
  if (status === 'dropped') return { ...rest, status: 'done', dropped: 'yes', doneOn: day(at) };
  return { ...rest, status: 'done', doneOn: day(at) };
}

interface Row {
  kind: BrainDataKind;
  id: string;
  source: DataSource;
  title: string;
  text: string;
  facts: string;
  aliases: string;
  updated_at: number;
  workspaces: string;
  // Where he put it from the app, if he did
  placed: string | null;
}

// An item with his place on top of the import's (data_places)
const SELECT_ITEMS = `SELECT d.*, p.workspaces AS placed FROM data_items d
  LEFT JOIN data_places p ON p.kind = d.kind AND p.item_id = d.id`;

/** Whether an item is in the workspace a list shows (left out: all; null: General, in none). */
export function inWorkspace(item: { workspaceIds?: readonly string[] }, workspace: string | null | undefined): boolean {
  if (workspace === undefined) return true;
  const ids = item.workspaceIds ?? [];
  if (workspace === null) return ids.length === 0;
  return ids.includes(workspace);
}

function toItem(row: Row): DataItem {
  return {
    kind: row.kind,
    id: row.id,
    source: row.source,
    title: row.title,
    text: row.text,
    facts: JSON.parse(row.facts) as Record<string, string>,
    aliases: JSON.parse(row.aliases) as string[],
    updatedAt: Number(row.updated_at),
    workspaceIds: JSON.parse(row.placed ?? row.workspaces ?? '[]') as string[],
  };
}

/** A document's key: an own item's id without its part number (`kf:<source>:<file>:<n>` → `kf:<source>:<file>`). */
export const ownDocKey = (id: string) => id.slice(0, id.lastIndexOf(':'));

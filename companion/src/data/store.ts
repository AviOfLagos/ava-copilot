import type { DatabaseSync } from 'node:sqlite';
import { BRAIN_DATA_KIND_MAX } from '@protocol';
import type { BrainDataItem, BrainDataKind } from '@protocol';
import { fail } from '../errors';

/**
 * His knowledge, people, tasks and Inbox in Ava Brain's store (docs/desktop-app.md §7.9, D7d): copied from the
 * extension on his click, so Ava answers about them with Chrome quit. In ava.db beside the conversations. Never a key.
 *
 * An import replaces what the previous import brought, kind by kind. Tasks Ava adds here (`source = 'ava'`) are hers
 * and stay; the imported ones are the extension's, and only change there.
 */

export type DataSource = 'import' | 'ava';

export interface DataItem extends BrainDataItem {
  kind: BrainDataKind;
  source: DataSource;
}

// What one search or list gives the model
export const DATA_RESULTS_MAX = 8;
// A found item's text is cut to this, so a few items fit in a turn
export const DATA_SNIPPET_CHARS = 1500;
export const TASK_STATUSES = ['todo', 'doing', 'done'] as const;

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
    `);
  }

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
        `INSERT INTO data_staged (kind, id, title, text, facts, aliases, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (kind, id) DO UPDATE SET title = excluded.title, text = excluded.text, facts = excluded.facts,
           aliases = excluded.aliases, updated_at = excluded.updated_at`,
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
            `INSERT INTO data_items (kind, id, source, title, text, facts, aliases, updated_at)
             SELECT kind, id, 'import', title, text, facts, aliases, updated_at FROM data_staged WHERE kind = ?
             ON CONFLICT (kind, id) DO NOTHING`,
          )
          .run(kind);
        this.db.prepare('DELETE FROM data_staged WHERE kind = ?').run(kind);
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
      .prepare('SELECT * FROM data_items WHERE kind = ? ORDER BY updated_at DESC')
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
    const row = this.db.prepare('SELECT * FROM data_items WHERE kind = ? AND id = ?').get(kind, id) as Row | undefined;
    return row ? toItem(row) : null;
  }

  /** A task Ava adds for him, kept here as hers. */
  addTask(title: string, notes: string, due: string | null, at: number): DataItem {
    const id = `ava-${this.newId()}`;
    const facts: Record<string, string> = { status: 'todo', ...(due ? { due } : {}) };
    this.db
      .prepare(
        `INSERT INTO data_items (kind, id, source, title, text, facts, aliases, updated_at)
         VALUES ('tasks', ?, 'ava', ?, ?, ?, '[]', ?)`,
      )
      .run(id, title, notes, JSON.stringify(facts), at);
    return this.get('tasks', id)!;
  }

  /** Moves one of Ava's own tasks; an imported one is the extension's, and changes there. */
  setTaskStatus(id: string, status: (typeof TASK_STATUSES)[number], at: number): DataItem {
    const task = this.get('tasks', id);
    if (!task) fail('not_found', 'There is no task with that id.');
    if (task.source !== 'ava') {
      fail('invalid', 'That task is on his task board in the browser: it changes there, not here.');
    }
    const facts = { ...task.facts, status };
    this.db
      .prepare("UPDATE data_items SET facts = ?, updated_at = ? WHERE kind = 'tasks' AND id = ?")
      .run(JSON.stringify(facts), at, id);
    return this.get('tasks', id)!;
  }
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
  };
}

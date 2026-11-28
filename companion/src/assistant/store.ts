import { chmodSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

/**
 * Ava's own store in Ava Brain (docs/desktop-app.md §7.4): the conversations it answers, its memory notes and its
 * settings, in `ava.db` in Ava Brain's data folder (Node's built-in SQLite, no dependency). Never a key: keys live in
 * the Keychain (KeyStore).
 */

export const AVA_DB_FILE = 'ava.db';
// What a turn reads back of its conversation
export const HISTORY_TURNS = 30;
export const MEMORY_MAX = 500;

export interface StoredMessage {
  role: 'user' | 'assistant';
  text: string;
  at: number;
  // Written in a turn that read outside content (a page, the browser's answer): a later turn reading it is tainted too
  tainted?: boolean;
}

export interface MemoryNote {
  id: number;
  text: string;
  at: number;
  tainted: boolean;
}

export class AvaStore {
  private readonly db: DatabaseSync;

  constructor(dataDir: string | ':memory:') {
    const path = dataDir === ':memory:' ? ':memory:' : join(dataDir, AVA_DB_FILE);
    const fresh = path !== ':memory:' && !existsSync(path);
    this.db = new DatabaseSync(path);
    if (fresh) chmodSync(path, 0o600);
    // The WAL files get the umask; the data folder is 0700 anyway
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      CREATE TABLE IF NOT EXISTS messages (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        conversation TEXT NOT NULL,
        role TEXT NOT NULL CHECK (role IN ('user', 'assistant')),
        text TEXT NOT NULL,
        at INTEGER NOT NULL,
        tainted INTEGER NOT NULL DEFAULT 0
      );
      CREATE INDEX IF NOT EXISTS messages_conversation ON messages (conversation, id);
      CREATE TABLE IF NOT EXISTS memory (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        text TEXT NOT NULL,
        at INTEGER NOT NULL,
        tainted INTEGER NOT NULL DEFAULT 0
      );
      CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    `);
    // A database from before taint was kept gets the columns (an existing table is not changed by CREATE … IF NOT EXISTS)
    for (const table of ['messages', 'memory']) {
      const columns = this.db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[];
      if (!columns.some(column => column.name === 'tainted')) {
        this.db.exec(`ALTER TABLE ${table} ADD COLUMN tainted INTEGER NOT NULL DEFAULT 0`);
      }
    }
  }

  /** The same database, for the stores beside this one (agents and their runs, D7c). */
  get database(): DatabaseSync {
    return this.db;
  }

  add(conversation: string, message: StoredMessage): void {
    this.db
      .prepare('INSERT INTO messages (conversation, role, text, at, tainted) VALUES (?, ?, ?, ?, ?)')
      .run(conversation, message.role, message.text, message.at, message.tainted ? 1 : 0);
  }

  /** The newest `turns` messages of a conversation, oldest first. */
  history(conversation: string, turns = HISTORY_TURNS): StoredMessage[] {
    const rows = this.db
      .prepare('SELECT role, text, at, tainted FROM messages WHERE conversation = ? ORDER BY id DESC LIMIT ?')
      .all(conversation, turns) as unknown as (Omit<StoredMessage, 'tainted'> & { tainted: number })[];
    return rows.reverse().map(row => ({ ...row, tainted: row.tainted === 1 }));
  }

  remember(text: string, at: number, tainted = false): MemoryNote {
    const result = this.db
      .prepare('INSERT INTO memory (text, at, tainted) VALUES (?, ?, ?)')
      .run(text, at, tainted ? 1 : 0);
    // The oldest go past MEMORY_MAX
    this.db
      .prepare('DELETE FROM memory WHERE id NOT IN (SELECT id FROM memory ORDER BY id DESC LIMIT ?)')
      .run(MEMORY_MAX);
    return { id: Number(result.lastInsertRowid), text, at, tainted };
  }

  /** Notes whose words match the query (every word, any order), newest first; the newest notes for an empty query. */
  recall(query: string, limit = 10): MemoryNote[] {
    const words = query
      .toLowerCase()
      .split(/\s+/)
      .filter(word => word.length > 1)
      .slice(0, 8);
    const notes = (
      this.db.prepare('SELECT id, text, at, tainted FROM memory ORDER BY id DESC').all() as unknown as (Omit<
        MemoryNote,
        'tainted'
      > & { tainted: number })[]
    ).map(note => ({ ...note, tainted: note.tainted === 1 }));
    return notes.filter(note => words.every(word => note.text.toLowerCase().includes(word))).slice(0, limit);
  }

  forget(id: number): boolean {
    return Number(this.db.prepare('DELETE FROM memory WHERE id = ?').run(id).changes) > 0;
  }

  setting(key: string): string | null {
    const row = this.db.prepare('SELECT value FROM settings WHERE key = ?').get(key) as { value: string } | undefined;
    return row?.value ?? null;
  }

  setSetting(key: string, value: string | null): void {
    if (value === null) this.db.prepare('DELETE FROM settings WHERE key = ?').run(key);
    else
      this.db
        .prepare(
          'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
        )
        .run(key, value);
  }

  close(): void {
    this.db.close();
  }
}

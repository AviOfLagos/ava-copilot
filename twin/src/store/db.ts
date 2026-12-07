import { chmodSync, existsSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { DEFAULT_SETTINGS } from '../types';
import type { Settings } from '../types';
import { TABLES, migrate } from './schema';

type Param = string | number | bigint | null;

/**
 * twin.db, opened (docs/twin/data-model.md). The one place SQL runs through, so every part shares one transaction
 * depth and one change counter: caches built from the data (the reply index) are thrown away when it moves.
 */
export class Db {
  private readonly db: DatabaseSync;
  private depth = 0;
  private changes = 0;
  readonly now: () => number;

  constructor(file: string, now: () => number = Date.now) {
    const fresh = file !== ':memory:' && !existsSync(file);
    this.db = new DatabaseSync(file);
    // Messages are private: the file is the user's only
    if (fresh) chmodSync(file, 0o600);
    migrate(this.db);
    // What is deleted is overwritten, not left in freed pages for whoever reads the file's bytes
    this.db.exec('PRAGMA secure_delete = ON');
    this.now = now;
  }

  all<T>(sql: string, ...params: Param[]): T[] {
    return this.db.prepare(sql).all(...params) as unknown as T[];
  }

  get<T>(sql: string, ...params: Param[]): T | undefined {
    return this.db.prepare(sql).get(...params) as unknown as T | undefined;
  }

  run(sql: string, ...params: Param[]): { changes: number; id: number } {
    const result = this.db.prepare(sql).run(...params);
    this.changes += 1;
    return { changes: Number(result.changes), id: Number(result.lastInsertRowid) };
  }

  /** Everything inside commits together or not at all; a call inside another joins it. */
  tx<T>(work: () => T): T {
    if (this.depth > 0) return work();
    this.db.exec('BEGIN');
    this.depth = 1;
    try {
      const result = work();
      this.db.exec('COMMIT');
      return result;
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    } finally {
      this.depth = 0;
    }
  }

  /** Moves whenever something was written. */
  get generation(): number {
    return this.changes;
  }

  // Named counters for caches: whoever changes the pairs touches 'pairs', and the reply index rebuilds
  private readonly marks = new Map<string, number>();

  touch(name: string): void {
    this.marks.set(name, (this.marks.get(name) ?? 0) + 1);
  }

  mark(name: string): number {
    return this.marks.get(name) ?? 0;
  }

  settings(): Settings {
    const rows = this.all<{ key: string; value: string }>('SELECT key, value FROM settings');
    const stored: Record<string, unknown> = {};
    for (const row of rows) {
      try {
        stored[row.key] = JSON.parse(row.value);
      } catch {
        // A broken value reads as its default
      }
    }
    return {
      enabled: stored.enabled === true,
      myNames: Array.isArray(stored.myNames)
        ? stored.myNames.filter((name): name is string => typeof name === 'string')
        : DEFAULT_SETTINGS.myNames,
      dialCode: typeof stored.dialCode === 'string' && /^\d{1,4}$/.test(stored.dialCode) ? stored.dialCode : null,
      autoImport: stored.autoImport === true,
      cloudDrafts: stored.cloudDrafts === true,
      hostPeople: stored.hostPeople !== false,
    };
  }

  setSettings(patch: Partial<Settings>): Settings {
    this.tx(() => {
      for (const [key, value] of Object.entries(patch)) {
        if (value === undefined || !(key in DEFAULT_SETTINGS)) continue;
        this.run(
          'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
          key,
          JSON.stringify(value),
        );
      }
    });
    return this.settings();
  }

  /** Every table emptied and the file shrunk: nothing learned or imported is left. */
  wipe(): void {
    this.tx(() => {
      for (const table of TABLES) this.db.exec(`DELETE FROM ${table}`);
      this.db.exec('DELETE FROM sqlite_sequence');
    });
    this.changes += 1;
    for (const name of this.marks.keys()) this.touch(name);
    this.touch('pairs');
    this.db.exec('VACUUM');
    this.scrub();
  }

  /**
   * After something was forgotten: the write-ahead log is folded into the file and emptied, so the words are not
   * still in `twin.db-wal` while the host keeps the file open.
   */
  scrub(): void {
    if (this.depth > 0) return;
    try {
      this.db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    } catch {
      // A reader holding the log open: the next scrub or close folds it
    }
  }

  close(): void {
    this.db.close();
  }
}

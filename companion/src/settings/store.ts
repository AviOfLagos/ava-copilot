import type { DatabaseSync } from 'node:sqlite';
import {
  MEMORY_RECORD,
  forgottenBetween,
  joinMarks,
  memoryMarks,
  mergeMemory,
  SETTINGS_RECORD_BYTES,
  SETTINGS_RECORDS,
  holdsSecretField,
  windowChangeProblem,
  withoutLocalFields,
} from '@protocol';
import type { SettingsRecord, SettingsRecordName } from '@protocol';
import { fail } from '../errors';

/**
 * One set of settings for the extension and the app (docs/desktop-port.md §1): the extension's chrome.storage
 * records on the list, one row each in ava.db with the time it was last written. The newer write wins, per record,
 * whichever side made it. Every write gets the next number (`seq`), so the extension asks only for what changed
 * since its last sync. Never a key or token.
 */
export class SettingsStore {
  constructor(private readonly db: DatabaseSync) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS settings_records (
        name TEXT PRIMARY KEY,
        value TEXT NOT NULL,
        updated_at INTEGER NOT NULL,
        seq INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS settings_records_seq ON settings_records (seq);
    `);
  }

  all(): SettingsRecord[] {
    const rows = this.db.prepare('SELECT * FROM settings_records ORDER BY name').all() as unknown as Row[];
    return rows.map(toRecord);
  }

  get(name: SettingsRecordName): SettingsRecord | null {
    const row = this.db.prepare('SELECT * FROM settings_records WHERE name = ?').get(name) as Row | undefined;
    return row ? toRecord(row) : null;
  }

  /** The highest number given to a write so far (0: none yet). */
  cursor(): number {
    const row = this.db.prepare('SELECT MAX(seq) AS seq FROM settings_records').get() as { seq: number | null };
    return Number(row.seq ?? 0);
  }

  /** Records written after `since`, oldest first. */
  changedSince(since: number): SettingsRecord[] {
    const rows = this.db
      .prepare('SELECT * FROM settings_records WHERE seq > ? ORDER BY seq')
      .all(since) as unknown as Row[];
    return rows.map(toRecord);
  }

  /**
   * Keeps `record` when it is newer than the one here (or there is none); a tie keeps the one here, so a record sent
   * again changes nothing. Returns whether it was kept.
   */
  offer(record: SettingsRecord, now: number): boolean {
    const value = checked(record.name, record.value);
    // A time ahead of this clock would win every later write: it counts as now
    const updatedAt = Math.min(record.updatedAt, now);
    const current = this.get(record.name);
    if (current && record.name === MEMORY_RECORD) {
      // His memory is merged fact by fact: both sides write it, and neither may lose the other's fact
      const merged = checked(record.name, mergeMemory(current.value, value, updatedAt > current.updatedAt));
      if (JSON.stringify(merged) === JSON.stringify(current.value)) return false;
      // Never older than what it replaces, so the extension takes the merge back
      this.write(record.name, merged, Math.max(updatedAt, current.updatedAt + 1));
      return true;
    }
    if (current && updatedAt <= current.updatedAt) return false;
    this.write(record.name, value, updatedAt);
    return true;
  }

  /**
   * His change in the app's window: the fields he changed over the record here, written now. Only a record the
   * extension has sent can be changed, so a field is never set without the rest of its record.
   */
  change(name: SettingsRecordName, changes: Record<string, unknown>, base: number, now: number): SettingsRecord {
    const current = this.get(name);
    if (!current) {
      fail('not_found', 'Open Ava in your browser once, paired with Ava Brain, so its settings come here first.');
    }
    // Made on an older copy: it would put back what changed since (a fact Ava just learnt, say)
    if (current.updatedAt !== base)
      fail('invalid', 'This changed in your browser a moment ago. Look again and redo it.');
    const problem = windowChangeProblem(name, changes);
    if (problem) fail('invalid', problem);
    let value = checked(name, { ...current.value, ...changes });
    if (name === MEMORY_RECORD) {
      // A fact taken out here is marked forgotten, so the extension's copy of it does not come back on the merge
      const marks = forgottenBetween(current.value, value, now);
      if (marks.length) value = { ...value, forgotten: joinMarks(memoryMarks(current.value), marks) };
    }
    // Never older than what it replaces, even if the clock went back
    this.write(name, value, Math.max(now, current.updatedAt + 1));
    return this.get(name)!;
  }

  private write(name: SettingsRecordName, value: Record<string, unknown>, updatedAt: number): void {
    this.db
      .prepare(
        `INSERT INTO settings_records (name, value, updated_at, seq) VALUES (?, ?, ?, ?)
         ON CONFLICT (name) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at, seq = excluded.seq`,
      )
      .run(name, JSON.stringify(value), updatedAt, this.cursor() + 1);
  }
}

function checked(name: string, value: Record<string, unknown>): Record<string, unknown> {
  if (!(SETTINGS_RECORDS as readonly string[]).includes(name)) fail('invalid', 'That is not a setting Ava shares.');
  if (holdsSecretField(value)) fail('invalid', 'A setting may not hold a key or token.');
  if (JSON.stringify(value).length > SETTINGS_RECORD_BYTES) fail('invalid', 'That setting is too large.');
  return withoutLocalFields(name as SettingsRecordName, value);
}

interface Row {
  name: SettingsRecordName;
  value: string;
  updated_at: number;
  seq: number;
}

function toRecord(row: Row): SettingsRecord {
  return {
    name: row.name,
    value: JSON.parse(row.value) as Record<string, unknown>,
    updatedAt: Number(row.updated_at),
  };
}

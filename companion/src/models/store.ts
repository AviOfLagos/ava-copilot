import type { DatabaseSync } from 'node:sqlite';
import { MIRROR_CHANGES_MAX, modelsChangeSchema, modelsMirrorSchema } from '@protocol';
import type { ModelsChange, ModelsMirror, QueuedModelsChange } from '@protocol';
import { fail } from '../errors';

/**
 * The extension's models as it last sent them, and the changes he made in the app's Models view that it has not made
 * yet (docs/desktop-port.md §3, models). In ava.db beside the conversations. Never a key: the picture says only
 * whether one is saved.
 */
export class ModelsStore {
  constructor(
    private readonly db: DatabaseSync,
    private readonly newId: () => string = () => crypto.randomUUID(),
  ) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS models_mirror (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        mirror TEXT NOT NULL,
        received_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS models_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS models_changes (
        id TEXT PRIMARY KEY,
        at INTEGER NOT NULL,
        target TEXT NOT NULL,
        change TEXT NOT NULL
      );
    `);
  }

  putMirror(mirror: ModelsMirror, at: number): void {
    this.db
      .prepare(
        'INSERT INTO models_mirror (id, mirror, received_at) VALUES (1, ?, ?) ON CONFLICT (id) DO UPDATE SET mirror = excluded.mirror, received_at = excluded.received_at',
      )
      .run(JSON.stringify(mirror), at);
  }

  /** The last picture, or null (none yet, or one this version cannot read). */
  mirror(): { mirror: ModelsMirror; receivedAt: number } | null {
    const row = this.db.prepare('SELECT mirror, received_at FROM models_mirror WHERE id = 1').get() as
      { mirror: string; received_at: number } | undefined;
    if (!row) return null;
    try {
      const parsed = modelsMirrorSchema.safeParse(JSON.parse(row.mirror));
      return parsed.success ? { mirror: parsed.data, receivedAt: row.received_at } : null;
    } catch {
      return null;
    }
  }

  /**
   * His change, for the extension's next tick. A newer change to the same role or setting replaces one still waiting,
   * so the extension makes only the last.
   */
  queue(change: ModelsChange, at: number): QueuedModelsChange {
    const parsed = modelsChangeSchema.parse(change);
    const target = parsed.kind === 'role' ? `role:${parsed.role}` : `setting:${parsed.key}`;
    this.db.prepare('DELETE FROM models_changes WHERE target = ?').run(target);
    const count = Number((this.db.prepare('SELECT COUNT(*) AS n FROM models_changes').get() as { n: number }).n);
    if (count >= MIRROR_CHANGES_MAX) fail('rate_limit', 'Too many changes wait for the browser. Open Chrome first.');
    const queued = { id: this.newId(), at, change: parsed };
    this.db
      .prepare('INSERT INTO models_changes (id, at, target, change) VALUES (?, ?, ?, ?)')
      .run(queued.id, at, target, JSON.stringify(parsed));
    return queued;
  }

  pending(): QueuedModelsChange[] {
    const rows = this.db.prepare('SELECT id, at, change FROM models_changes ORDER BY at, id').all() as {
      id: string;
      at: number;
      change: string;
    }[];
    const out: QueuedModelsChange[] = [];
    for (const row of rows) {
      const parsed = modelsChangeSchema.safeParse(JSON.parse(row.change));
      if (parsed.success) out.push({ id: row.id, at: row.at, change: parsed.data });
    }
    return out;
  }

  /** The browser's provider Ava's model was chosen from in the app, and when Ava's model was set then. */
  setChosenProvider(providerId: string, setAt: number | null): void {
    this.db
      .prepare(
        'INSERT INTO models_meta (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value',
      )
      .run('chosen-provider', JSON.stringify({ providerId, setAt }));
  }

  chosenProvider(): { providerId: string; setAt: number | null } | null {
    const row = this.db.prepare("SELECT value FROM models_meta WHERE key = 'chosen-provider'").get() as
      { value: string } | undefined;
    try {
      return row ? (JSON.parse(row.value) as { providerId: string; setAt: number | null }) : null;
    } catch {
      return null;
    }
  }

  ack(ids: string[]): void {
    const remove = this.db.prepare('DELETE FROM models_changes WHERE id = ?');
    for (const id of ids) remove.run(id);
  }
}

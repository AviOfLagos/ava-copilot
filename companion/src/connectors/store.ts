import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import { toolPolicySchema } from '@protocol';
import type { BrainConnectorAuth, MirrorTool } from '@protocol';

/** His choice for one tool, and the version of the tool he chose it for. */
export interface ToolChoice {
  hash: string;
  policy: MirrorTool['policy'];
}

export interface ConnectorRow {
  id: string;
  name: string;
  url: string;
  authKind: BrainConnectorAuth;
  enabled: boolean;
  choices: Record<string, ToolChoice>;
  // The encrypted token or sign-in (secrets.ts), or null
  secret: string | null;
  createdAt: number;
}

const choicesSchema = z.record(
  z.string(),
  z.object({ hash: z.string().regex(/^[0-9a-f]{64}$/), policy: toolPolicySchema }),
);

interface RawRow {
  id: string;
  name: string;
  url: string;
  auth_kind: string;
  enabled: number;
  choices: string;
  secret: string | null;
  created_at: number;
}

function toRow(raw: RawRow): ConnectorRow {
  let choices: Record<string, ToolChoice> = {};
  try {
    choices = choicesSchema.parse(JSON.parse(raw.choices));
  } catch {
    // A choice that cannot be read is no choice: its tools are off until he chooses again
  }
  return {
    id: raw.id,
    name: raw.name,
    url: raw.url,
    authKind: (['none', 'token', 'oauth'] as const).find(kind => kind === raw.auth_kind) ?? 'none',
    enabled: raw.enabled === 1,
    choices,
    secret: raw.secret,
    createdAt: raw.created_at,
  };
}

/** Ava's own connectors (docs/desktop-app.md §7.12), in ava.db. A secret is kept only encrypted. */
export class BrainConnectorsStore {
  constructor(private readonly db: DatabaseSync) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS brain_connectors (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        url TEXT NOT NULL,
        auth_kind TEXT NOT NULL,
        enabled INTEGER NOT NULL,
        choices TEXT NOT NULL DEFAULT '{}',
        secret TEXT,
        created_at INTEGER NOT NULL
      );
    `);
  }

  list(): ConnectorRow[] {
    return (this.db.prepare('SELECT * FROM brain_connectors ORDER BY created_at').all() as unknown as RawRow[]).map(
      toRow,
    );
  }

  get(id: string): ConnectorRow | null {
    const raw = this.db.prepare('SELECT * FROM brain_connectors WHERE id = ?').get(id) as unknown as RawRow | undefined;
    return raw ? toRow(raw) : null;
  }

  add(row: ConnectorRow): void {
    this.db
      .prepare(
        'INSERT INTO brain_connectors (id, name, url, auth_kind, enabled, choices, secret, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      )
      .run(
        row.id,
        row.name,
        row.url,
        row.authKind,
        row.enabled ? 1 : 0,
        JSON.stringify(row.choices),
        row.secret,
        row.createdAt,
      );
  }

  setEnabled(id: string, enabled: boolean): void {
    this.db.prepare('UPDATE brain_connectors SET enabled = ? WHERE id = ?').run(enabled ? 1 : 0, id);
  }

  setChoices(id: string, choices: Record<string, ToolChoice>): void {
    this.db.prepare('UPDATE brain_connectors SET choices = ? WHERE id = ?').run(JSON.stringify(choices), id);
  }

  setSecret(id: string, secret: string | null): void {
    this.db.prepare('UPDATE brain_connectors SET secret = ? WHERE id = ?').run(secret, id);
  }

  remove(id: string): void {
    this.db.prepare('DELETE FROM brain_connectors WHERE id = ?').run(id);
  }
}

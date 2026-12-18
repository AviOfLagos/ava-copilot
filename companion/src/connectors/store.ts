import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import { toolPolicySchema } from '@protocol';
import { brainConnectorCommandSchema } from '@protocol';
import type { BrainConnectorAuth, BrainConnectorCommand, BrainConnectorTransport, MirrorTool } from '@protocol';
import { uniqueSlug } from './names';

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
  // Its tools' prefix for the model (names.ts); unique among his connectors
  slug: string;
  transport: BrainConnectorTransport;
  // A program on this Mac (stdio), else null
  command: BrainConnectorCommand | null;
  // The header ("header" auth) or the program's variable its key goes in
  headerName: string | null;
  // Tools he marked "Always ask"
  confirm: string[];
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
  slug: string | null;
  transport: string | null;
  command: string | null;
  header_name: string | null;
  confirm: string | null;
}

function parsed<T>(text: string | null, parse: (value: unknown) => T, fallback: T): T {
  if (!text) return fallback;
  try {
    return parse(JSON.parse(text));
  } catch {
    return fallback;
  }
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
    authKind: (['none', 'token', 'header', 'oauth'] as const).find(kind => kind === raw.auth_kind) ?? 'none',
    enabled: raw.enabled === 1,
    choices,
    secret: raw.secret,
    createdAt: raw.created_at,
    slug: raw.slug ?? '',
    transport: raw.transport === 'stdio' ? 'stdio' : 'http',
    command: parsed(raw.command, value => brainConnectorCommandSchema.parse(value), null),
    headerName: raw.header_name,
    // A list that cannot be read keeps nothing, and asks no less: every tool he did not allow stays off
    confirm: parsed(raw.confirm, value => z.array(z.string().max(128)).max(500).parse(value), []),
  };
}

// Added after the first version: each only ever added, so a row written by an older Ava Brain reads the same
const ADDED_COLUMNS: [string, string][] = [
  ['slug', 'TEXT'],
  ['transport', "TEXT NOT NULL DEFAULT 'http'"],
  ['command', 'TEXT'],
  ['header_name', 'TEXT'],
  ['confirm', "TEXT NOT NULL DEFAULT '[]'"],
];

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
    const have = new Set(
      (db.prepare('PRAGMA table_info(brain_connectors)').all() as unknown as { name: string }[]).map(col => col.name),
    );
    for (const [name, type] of ADDED_COLUMNS) {
      if (!have.has(name)) db.exec(`ALTER TABLE brain_connectors ADD COLUMN ${name} ${type}`);
    }
    // A connector from before prefixes gets one now, in the order he added them
    const rows = this.list();
    for (const row of rows.filter(item => !item.slug)) {
      const slug = uniqueSlug(
        row.name,
        this.list().map(item => item.slug),
      );
      db.prepare('UPDATE brain_connectors SET slug = ? WHERE id = ?').run(slug, row.id);
    }
    // Two connectors can never share a prefix, whatever writes the table
    db.exec('CREATE UNIQUE INDEX IF NOT EXISTS brain_connectors_slug ON brain_connectors (slug)');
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
        'INSERT INTO brain_connectors (id, name, url, auth_kind, enabled, choices, secret, created_at, slug, transport, command, header_name, confirm) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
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
        row.slug,
        row.transport,
        row.command ? JSON.stringify(row.command) : null,
        row.headerName,
        JSON.stringify(row.confirm),
      );
  }

  /** His edit: a new name, or a new place (the caller forgets the key and choices with it). */
  edit(id: string, fields: Partial<Pick<ConnectorRow, 'name' | 'url' | 'command' | 'headerName'>>): void {
    const row = this.get(id);
    if (!row) return;
    const next = { ...row, ...fields };
    this.db
      .prepare('UPDATE brain_connectors SET name = ?, url = ?, command = ?, header_name = ? WHERE id = ?')
      .run(next.name, next.url, next.command ? JSON.stringify(next.command) : null, next.headerName, id);
  }

  setConfirm(id: string, confirm: string[]): void {
    this.db.prepare('UPDATE brain_connectors SET confirm = ? WHERE id = ?').run(JSON.stringify(confirm), id);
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

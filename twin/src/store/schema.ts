import type { DatabaseSync } from 'node:sqlite';

/**
 * twin.db's tables (docs/twin/data-model.md). One entry per schema number, applied in order when the file is opened.
 * A migration only adds; a breaking change copies into a new table.
 */
const MIGRATIONS: string[] = [
  `
  CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);

  CREATE TABLE sources (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    kind TEXT NOT NULL,
    label TEXT NOT NULL,
    origin TEXT NOT NULL,
    fingerprint TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('reading', 'ok', 'failed')),
    cloud INTEGER NOT NULL DEFAULT 0,
    added_at INTEGER NOT NULL,
    read_at INTEGER,
    error TEXT
  );
  CREATE UNIQUE INDEX sources_fingerprint ON sources (kind, fingerprint);

  CREATE TABLE people (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    name_by TEXT NOT NULL DEFAULT 'twin' CHECK (name_by IN ('twin', 'user')),
    grp TEXT NOT NULL DEFAULT 'other',
    grp_by TEXT NOT NULL DEFAULT 'twin' CHECK (grp_by IN ('twin', 'user')),
    hints TEXT NOT NULL DEFAULT '[]',
    never INTEGER NOT NULL DEFAULT 0,
    autopilot INTEGER NOT NULL DEFAULT 0,
    ava_id TEXT,
    created_at INTEGER NOT NULL
  );

  CREATE TABLE handles (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    person_id INTEGER NOT NULL REFERENCES people (id),
    platform TEXT NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('phone', 'email', 'username', 'name')),
    value TEXT NOT NULL,
    display TEXT NOT NULL,
    how TEXT NOT NULL DEFAULT 'seen',
    created_at INTEGER NOT NULL
  );
  -- A number, an address or a username is one account. A name is not: two people can be saved under the same name
  CREATE UNIQUE INDEX handles_identity ON handles (platform, kind, value) WHERE kind != 'name';
  CREATE UNIQUE INDEX handles_name ON handles (platform, value, person_id) WHERE kind = 'name';
  CREATE INDEX handles_person ON handles (person_id);
  CREATE INDEX handles_value ON handles (kind, value);

  CREATE TABLE handle_sources (
    handle_id INTEGER NOT NULL REFERENCES handles (id),
    source_id INTEGER NOT NULL REFERENCES sources (id),
    PRIMARY KEY (handle_id, source_id)
  );

  CREATE TABLE links (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    a INTEGER NOT NULL,
    b INTEGER NOT NULL,
    score REAL NOT NULL,
    signals TEXT NOT NULL,
    state TEXT NOT NULL CHECK (state IN ('open', 'same', 'different')),
    at INTEGER NOT NULL,
    answered_at INTEGER,
    UNIQUE (a, b)
  );

  CREATE TABLE merges (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    kept INTEGER NOT NULL,
    dropped INTEGER NOT NULL,
    handles TEXT NOT NULL,
    signals TEXT NOT NULL,
    by TEXT NOT NULL,
    at INTEGER NOT NULL
  );

  CREATE TABLE apart (
    a INTEGER NOT NULL,
    b INTEGER NOT NULL,
    at INTEGER NOT NULL,
    PRIMARY KEY (a, b)
  );

  CREATE TABLE conversations (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    source_id INTEGER NOT NULL REFERENCES sources (id),
    platform TEXT NOT NULL,
    key TEXT NOT NULL,
    title TEXT NOT NULL,
    is_group INTEGER NOT NULL DEFAULT 0,
    handle_id INTEGER REFERENCES handles (id),
    UNIQUE (platform, key)
  );

  CREATE TABLE messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    conversation_id INTEGER NOT NULL REFERENCES conversations (id),
    source_id INTEGER NOT NULL REFERENCES sources (id),
    handle_id INTEGER REFERENCES handles (id),
    mine INTEGER NOT NULL,
    at INTEGER NOT NULL,
    timed INTEGER NOT NULL DEFAULT 1,
    text TEXT NOT NULL,
    kind TEXT NOT NULL DEFAULT 'text',
    hash TEXT NOT NULL,
    key TEXT NOT NULL UNIQUE
  );
  CREATE INDEX messages_conversation ON messages (conversation_id, at, id);
  CREATE INDEX messages_hash ON messages (conversation_id, hash);
  CREATE INDEX messages_source ON messages (source_id);
  CREATE INDEX messages_side ON messages (conversation_id, mine);
  CREATE INDEX messages_handle ON messages (handle_id);
  CREATE INDEX conversations_handle ON conversations (handle_id);

  CREATE TABLE pairs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    conversation_id INTEGER,
    person_id INTEGER NOT NULL,
    incoming TEXT NOT NULL,
    reply TEXT NOT NULL,
    at INTEGER NOT NULL,
    delay_ms INTEGER,
    weight REAL NOT NULL DEFAULT 1,
    origin TEXT NOT NULL DEFAULT 'history' CHECK (origin IN ('history', 'feedback')),
    key TEXT NOT NULL UNIQUE
  );
  CREATE INDEX pairs_person ON pairs (person_id);

  CREATE TABLE style_models (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    version INTEGER NOT NULL UNIQUE,
    algo TEXT NOT NULL,
    built_at INTEGER NOT NULL,
    active INTEGER NOT NULL DEFAULT 0,
    messages INTEGER NOT NULL,
    -- How many of the user's messages there were when this version was first built
    first_messages INTEGER NOT NULL DEFAULT 0,
    note TEXT NOT NULL DEFAULT ''
  );

  CREATE TABLE style_cards (
    model_id INTEGER NOT NULL REFERENCES style_models (id),
    scope TEXT NOT NULL,
    messages INTEGER NOT NULL,
    card TEXT NOT NULL,
    PRIMARY KEY (model_id, scope)
  );

  CREATE TABLE style_rules (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    scope TEXT NOT NULL,
    text TEXT NOT NULL,
    at INTEGER NOT NULL
  );

  CREATE TABLE drafts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    person_id INTEGER,
    incoming TEXT NOT NULL,
    ask TEXT NOT NULL DEFAULT '',
    candidates TEXT NOT NULL,
    model_version INTEGER,
    generator TEXT NOT NULL CHECK (generator IN ('none', 'local', 'cloud', 'host')),
    sensitive TEXT,
    at INTEGER NOT NULL
  );

  CREATE TABLE feedback (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    draft_id INTEGER,
    person_id INTEGER,
    kind TEXT NOT NULL CHECK (kind IN ('used', 'edited', 'rejected', 'not_me')),
    final TEXT,
    note TEXT NOT NULL DEFAULT '',
    distance INTEGER,
    model_version INTEGER,
    at INTEGER NOT NULL
  );

  CREATE TABLE quiz_rounds (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    pair_id INTEGER NOT NULL,
    person_id INTEGER NOT NULL,
    incoming TEXT NOT NULL,
    real TEXT NOT NULL,
    draft TEXT NOT NULL,
    real_first INTEGER NOT NULL,
    predictor TEXT NOT NULL,
    model_version INTEGER,
    answer TEXT,
    correct INTEGER,
    asked_at INTEGER NOT NULL,
    answered_at INTEGER
  );
  CREATE INDEX quiz_pair ON quiz_rounds (pair_id);
  `,
  `
  -- How an event was learned: the user said so ('told'), or the chat showed what they sent ('seen')
  ALTER TABLE feedback ADD COLUMN how TEXT NOT NULL DEFAULT 'told';
  `,
  `
  -- For a 'seen' event, the source whose read showed it: its words go when that source is removed
  ALTER TABLE feedback ADD COLUMN source_id INTEGER;
  `,
  `
  -- When a chat was last read (an export, or a live read): how fresh "they are waiting" can be. NULL: not since
  -- this column came
  ALTER TABLE conversations ADD COLUMN read_at INTEGER;
  `,
];

export const SCHEMA_VERSION = MIGRATIONS.length;

/** Brings an opened database up to the newest schema. A newer file than this code is refused, not guessed at. */
export function migrate(db: DatabaseSync): void {
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = OFF;');
  db.exec('CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)');
  const row = db.prepare("SELECT value FROM meta WHERE key = 'schema'").get() as { value: string } | undefined;
  const have = row ? Number(row.value) : 0;
  if (have > SCHEMA_VERSION) {
    throw new Error('This twin file was written by a newer version. Update the app to open it.');
  }
  for (let version = have; version < SCHEMA_VERSION; version += 1) {
    db.exec('BEGIN');
    try {
      db.exec(MIGRATIONS[version]);
      db.prepare(
        "INSERT INTO meta (key, value) VALUES ('schema', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
      ).run(String(version + 1));
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }
}

export const TABLES = [
  'quiz_rounds',
  'feedback',
  'drafts',
  'style_rules',
  'style_cards',
  'style_models',
  'pairs',
  'messages',
  'conversations',
  'apart',
  'merges',
  'links',
  'handle_sources',
  'handles',
  'people',
  'sources',
  'settings',
] as const;

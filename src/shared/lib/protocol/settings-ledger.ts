/**
 * Every setting Ava keeps, in one list: where it is stored, which code owns it, and since which ledger version
 * (docs/settings.md). A setting is renamed, moved or retired only by a line here, never by changing the code alone:
 *
 *   - a rename or move is a migration (SETTINGS_MIGRATIONS): old key, new key, and a transform if the shape changed.
 *     It runs once at startup, before anything reads settings, with a copy of what it touches kept first and put back
 *     if a step fails. The old key is left where it was: nothing he had is deleted.
 *   - a key no code reads any more is retired (SETTINGS_RETIRED), with the reason. Its value stays on disk.
 *   - a new key is added to SETTINGS_KEYS with the next version.
 *
 * The ledger test (`__tests__/settings-ledger.test.ts`) fails when the code names a key that is not here, when a key
 * here is no longer in the code without a migration or a retirement, and when a key of an older version is missing
 * from this list (`settings-ledger.lock.json`, which only grows). Its fixtures are settings as older builds wrote
 * them, with made-up values; every value must come through the migrations unchanged.
 *
 * This file has no imports: the extension's storage layer, the Ava app and Ava Brain all read it.
 */

/** Raised by one each time a migration or a new key is added. */
export const SETTINGS_LEDGER_VERSION = 1;

export type SettingsStoreName =
  /** The extension's chrome.storage.local, one key each */
  | 'extension.local'
  /** JSON files in the Ava app's Application Support/Ava folder */
  | 'desktop.files'
  /** The Ava window's localStorage */
  | 'desktop.window'
  /** Ava Brain's `settings` table in ava.db (key → text) */
  | 'brain.settings'
  /** Ava Brain's `settings_records` table: the extension's shared records, by name */
  | 'brain.records'
  /** JSON files in Ava Brain's data folder (Application Support/Avi Brain) */
  | 'brain.files';

export const SETTINGS_STORES: readonly SettingsStoreName[] = [
  'extension.local',
  'desktop.files',
  'desktop.window',
  'brain.settings',
  'brain.records',
  'brain.files',
];

/**
 * What a key holds. Every kind is kept through an update; the kind only says how much it matters if it were lost:
 * a `setting` or `connection` is his choice, `state` is what Ava worked out or is doing, `cache` can be rebuilt.
 */
export type SettingsKind = 'setting' | 'connection' | 'state' | 'cache';

export interface SettingsKey {
  store: SettingsStoreName;
  key: string;
  kind: SettingsKind;
  /** The code that reads and writes it. */
  owner: string;
  /** The ledger version that added it to this list (1: there before the ledger). */
  since: number;
}

export interface SettingsMigration {
  /** Unique and never reused: `<version>-<what>`, e.g. `2-look-into-appearance`. */
  id: string;
  /** The ledger version it brings a store to. */
  version: number;
  store: SettingsStoreName;
  from: string;
  /** The same as `from` for a change of shape in place. */
  to: string;
  /** Why, in a sentence. */
  why: string;
  /**
   * The value as the new key wants it. Must keep every field it does not understand. Without one the value is
   * copied as it is. For a change in place, return the value unchanged when it already has the new shape.
   */
  transform?: (value: unknown) => unknown;
}

export interface SettingsRetired {
  store: SettingsStoreName;
  key: string;
  /** The ledger version that retired it. */
  version: number;
  why: string;
}

/** Keys the code builds at run time (one per chat, say): the files that build them and the keys they make. */
export interface SettingsDynamic {
  store: SettingsStoreName;
  file: string;
  /** Fixed keys the file reaches through a map or a helper, when it has them. */
  keys?: readonly string[];
  /** The start of every key it builds, for those made per item. */
  prefixes?: readonly string[];
  why: string;
}

const k = (store: SettingsStoreName, kind: SettingsKind, owner: string, keys: string[], since = 1): SettingsKey[] =>
  keys.map(key => ({ store, key, kind, owner, since }));

export const SETTINGS_KEYS: readonly SettingsKey[] = [
  // ── Extension: chrome.storage.local ──────────────────────────────────────────────────────────────────────────────
  ...k('extension.local', 'setting', 'src/storage/lib/settings', [
    'general-settings',
    'appearance-settings',
    'tts-settings',
    'tracing-settings',
    'gate-settings',
    'firewall-settings',
    'voice-engine-settings',
    'audio-device-settings',
    'ambient-settings',
    'calendar-settings',
    'kb-settings',
    'meeting-settings',
    'brief-settings',
    'agent-models',
    'speech-to-text-model',
    'permission-rules',
    'gate-decision-log',
    'onboarding',
  ]),
  ...k('extension.local', 'setting', 'src/storage/lib', [
    'inbox-settings',
    'recording-settings',
    'workflow-settings',
    'model-settings',
    'personalities',
    'ava-core',
    'about-you',
    'voice-identity',
    'user-profile',
    'account-profile',
    'workspaces',
    'workspace-placement',
    'products',
    'skills',
    'favorites',
    'meet-voice-settings',
    'whatsapp-bulk-settings',
    // Chat Watcher: allowlist, modes, kill switch (docs/chat-watcher.md)
    'chat-watcher-settings',
    // The audience builder per workspace (docs/audience-builder.md): targeting, mode, queue, log
    'audience',
  ]),
  ...k('extension.local', 'setting', 'src/background', [
    'rounds',
    'whatsapp-remote-settings',
    'brain-settings',
    'update-settings',
    'backup-settings',
    'os-notifications-held',
    'highlights-default-off',
  ]),
  // Provider list and the vault's own state; the keys themselves are in the encrypted vault, never here
  ...k('extension.local', 'connection', 'src/storage/lib/settings/llmProviders.ts', [
    'llm-api-keys',
    'llm-api-keys-vault',
  ]),
  ...k('extension.local', 'connection', 'src/storage/lib/integrations/obsidianVault.ts', [
    'obsidian-vault',
    'obsidian-vault-sync',
  ]),
  ...k('extension.local', 'connection', 'src/background/integrations', ['vault-state', 'connectionHealth']),
  ...k('extension.local', 'state', 'src/background', [
    'settings-sync-state',
    'desktop-remote-state',
    'desktop-connections-sync',
    'desktop-models-sync',
    'desktop-skills-sync',
    'desktop-workflows-sync',
    'desktop-workspaces-sync',
    'ava-connectors-sync',
    'brain-agents-held',
    'brain-data-sync',
    'brain-knowledge-sync',
    'brain-meetings-sync',
    'brain-status',
    'browser-hands-state',
    'browserControl.epoch',
    'calendar-access-noticed',
    'capabilities-panel',
    'setup-state',
    'update-status',
    'backup-status',
    'followup-day',
    'followup-drafts',
    'growth-standup',
    'meet-voice-state',
    'memory-check-answers',
    'permission-rule-uses',
    'whatsapp-remote-state',
    'whatsapp-bulk-runs',
    'whatsapp-bulk-daily',
    'vocab-dismissed-seeds',
    'vocab-pending-corrections',
    'chat_sessions_meta',
    'ai-history',
  ]),
  ...k('extension.local', 'state', 'src/storage/lib/base/settings-migrate.ts', [
    'settings-ledger',
    'settings-ledger-backup',
  ]),
  ...k('extension.local', 'cache', 'src/background', [
    'model-health',
    'voice-health',
    'voice-trace',
    'tts-speaking',
    'usage',
  ]),

  // ── Ava app: JSON files in Application Support/Ava ──────────────────────────────────────────────────────────────
  ...k('desktop.files', 'setting', 'desktop/src/main', [
    'appearance.json',
    'stay-awake.json',
    'startup.json',
    'updates.json',
    'brain-host.json',
  ]),
  ...k('desktop.files', 'state', 'desktop/src/main', [
    'ready.json',
    'running.json',
    'watcher.json',
    'watcher-build.json',
    'settings-ledger.json',
  ]),

  // ── Ava app: the window's localStorage ──────────────────────────────────────────────────────────────────────────
  ...k('desktop.window', 'setting', 'desktop/src/renderer', [
    'ava.macVoice',
    'ava.floorPauseMinutes',
    'ava.floorMuted',
    'ava.talkEngine',
    'ava.microphone',
    'ava.speaker',
    'ava-rail-collapsed',
    'ava-chat-context',
    'ava-desktop-chats-list',
    'ava-workspace',
  ]),
  ...k('desktop.window', 'cache', 'desktop/src/renderer', ['ava-appearance', 'ava-look-shared', 'ava-helper-reminded']),
  ...k('desktop.window', 'state', 'desktop/src/renderer/settings-migrate.ts', [
    'ava.settings-ledger',
    'ava.settings-ledger-backup',
  ]),

  // ── Ava Brain: the `settings` table ─────────────────────────────────────────────────────────────────────────────
  ...k('brain.settings', 'setting', 'companion/src/assistant/loop.ts', [
    'model',
    'model-key-set',
    'model-set-at',
    'claude-code',
  ]),
  ...k('brain.settings', 'setting', 'companion/src/permissions/store.ts', ['permission-mode']),
  ...k('brain.settings', 'setting', 'companion/src/memory/learn.ts', ['memory-learn', 'memory-learn-proposed']),
  ...k('brain.settings', 'cache', 'companion/src', ['model-health', 'agents-synced-at', 'connection-health']),

  // ── Ava Brain: the shared records (SETTINGS_RECORDS in companion.ts) ────────────────────────────────────────────
  ...k('brain.records', 'setting', 'companion/src/settings/store.ts', [
    'general-settings',
    'appearance-settings',
    'personalities',
    'ava-core',
    'tracing-settings',
    'tts-settings',
    'voice-identity',
    'about-you',
    'meeting-settings',
    'brief-settings',
    'inbox-settings',
    'recording-settings',
    'whatsapp-remote-settings',
    'rounds',
  ]),

  // ── Ava Brain: JSON files in its data folder ────────────────────────────────────────────────────────────────────
  ...k('brain.files', 'connection', 'companion/src', [
    'auth.json',
    'pairing.json',
    'obsidian.json',
    'mcp.json',
    'calendar-access.json',
    'profiles.json',
  ]),
  // `state.json` is two files: whatsapp/state.json (quiet hours, linked number) and workflows/state.json
  ...k('brain.files', 'setting', 'companion/src', [
    'state.json',
    'agents-off.json',
    // Ava Keys' per-project command allow-lists (#60), ~/.ava-keys/allow.json, written by Avi
    'allow.json',
    'whatsapp-groups.json',
    'whatsapp-guests.json',
    'whatsapp-folders.json',
    'whatsapp-outreach.json',
    'recordings.json',
    // An agent's email limits (#79): the do-not-write list and who each sender has emailed
    'mail-limits.json',
  ]),
  ...k('brain.files', 'state', 'companion/src', [
    'agents-seen.json',
    'downloads-seen.json',
    'self-reports.json',
    'last-build.json',
    'diagnostics.json',
    'findings-book.json',
    'registrations.json',
  ]),
];

export const SETTINGS_DYNAMIC: readonly SettingsDynamic[] = [
  { store: 'extension.local', file: 'src/storage/lib/base/base.ts', why: 'createStorage itself, for every key' },
  {
    store: 'extension.local',
    file: 'src/storage/lib/chat/history.ts',
    prefixes: ['chat_messages_', 'chat_agent_step_'],
    why: 'one per chat of the old panel',
  },
  {
    store: 'extension.local',
    file: 'src/background/whatsapp/bulk/service.ts',
    prefixes: ['whatsapp-bulk-file:'],
    why: 'one attachment per bulk send',
  },
  { store: 'extension.local', file: 'src/side-panel/backup/file.ts', why: 'a backup reads every key' },
  {
    store: 'desktop.window',
    file: 'desktop/src/renderer/voice/devices.ts',
    keys: ['ava.microphone', 'ava.speaker'],
    why: 'the chosen microphone and speaker, through a map',
  },
  {
    store: 'desktop.window',
    file: 'desktop/src/renderer/App.tsx',
    prefixes: ['ava-desktop-chat'],
    why: "the window's open chat",
  },
  {
    store: 'desktop.window',
    file: 'desktop/src/renderer/chat/useChats.ts',
    prefixes: ['ava-desktop-chat'],
    why: "the window's open chat",
  },
  { store: 'desktop.window', file: 'desktop/src/renderer/settings-migrate.ts', why: 'the migrations, for any key' },
  { store: 'brain.settings', file: 'companion/src/assistant/store.ts', why: 'the settings table itself' },
  {
    store: 'brain.settings',
    file: 'companion/src/settings/migrate.ts',
    prefixes: ['settings-ledger:'],
    why: 'which migrations have run, one mark per Ava Brain store',
  },
  {
    store: 'extension.local',
    file: 'src/storage/lib/base/settings-migrate.ts',
    keys: ['settings-ledger', 'settings-ledger-backup'],
    why: 'which migrations have run, and copies of what the last runs changed',
  },
  { store: 'brain.settings', file: 'companion/src/chats/store.ts', prefixes: ['memory-learned:'], why: 'one per chat' },
  {
    store: 'brain.settings',
    file: 'companion/src/memory/learn.ts',
    prefixes: ['memory-learned:'],
    why: 'one per chat',
  },
];

export const SETTINGS_MIGRATIONS: readonly SettingsMigration[] = [];

export const SETTINGS_RETIRED: readonly SettingsRetired[] = [
  {
    store: 'extension.local',
    key: 'tasks-backfill-v1',
    version: 1,
    why: 'A one-time mark of a task backfill that has run everywhere; its code is gone.',
  },
];

/** The keys of one store the current code uses. */
export const settingsKeysOf = (store: SettingsStoreName): string[] =>
  SETTINGS_KEYS.filter(entry => entry.store === store).map(entry => entry.key);

/** Where a store keeps which migrations have run (in the store itself, so it travels with the data). */
export const SETTINGS_MARKER_KEY = 'settings-ledger';

export interface SettingsMarker {
  version: number;
  applied: string[];
  at: number;
}

/** One store, as the runner sees it. `undefined` is a key that is not there. */
export interface SettingsAdapter {
  store: SettingsStoreName;
  read(key: string): Promise<unknown> | unknown;
  write(key: string, value: unknown): Promise<void> | void;
  /** Only to put back a key a failed migration created. */
  remove(key: string): Promise<void> | void;
  readMarker(): Promise<SettingsMarker | undefined> | SettingsMarker | undefined;
  writeMarker(marker: SettingsMarker): Promise<void> | void;
  /** Keeps a copy of the keys about to change (absent ones as undefined) before any is written. */
  backup(copy: Record<string, unknown>): Promise<void> | void;
}

export interface SettingsMigrationReport {
  store: SettingsStoreName;
  ran: string[];
  /** Migrations whose old key was not there, or whose new key already had a value: nothing to do. */
  skipped: string[];
  /** Set when a step failed: everything it touched was put back, and the marker was not moved. */
  failed?: { id: string; message: string };
}

const plain = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * `incoming` laid under `kept`: every field `kept` has stays as it is, nested objects alike, and only what it lacks is
 * filled. How a migration and a new build's defaults may add to a value without replacing anything he set.
 */
export function fillMissing(kept: unknown, incoming: unknown): unknown {
  if (kept === undefined) return incoming;
  if (!plain(kept) || !plain(incoming)) return kept;
  const out: Record<string, unknown> = { ...kept };
  for (const [field, value] of Object.entries(incoming)) out[field] = fillMissing(kept[field], value);
  return out;
}

/**
 * Runs this store's pending migrations, in ledger order. Rules: a value at the new key is never replaced (it only gets
 * fields it lacks), the old key is left in place, a copy of every key it touches is kept first, and any failure puts
 * all of them back and leaves the marker where it was, so the next start tries again.
 */
export async function migrateSettings(
  adapter: SettingsAdapter,
  options: { migrations?: readonly SettingsMigration[]; version?: number; now?: () => number } = {},
): Promise<SettingsMigrationReport> {
  const migrations = (options.migrations ?? SETTINGS_MIGRATIONS).filter(m => m.store === adapter.store);
  const version = options.version ?? SETTINGS_LEDGER_VERSION;
  const now = options.now ?? Date.now;
  const marker = (await adapter.readMarker()) ?? { version: 0, applied: [], at: 0 };
  const applied = new Set(marker.applied);
  const pending = migrations.filter(m => !applied.has(m.id));
  const report: SettingsMigrationReport = { store: adapter.store, ran: [], skipped: [] };
  if (!pending.length) {
    if (marker.version < version) await adapter.writeMarker({ version, applied: [...applied], at: now() });
    return report;
  }

  const touched = [...new Set(pending.flatMap(m => [m.from, m.to]))];
  const copy: Record<string, unknown> = {};
  try {
    for (const key of touched) copy[key] = structuredClone(await adapter.read(key));
    await adapter.backup(copy);
  } catch (error) {
    // Nothing written yet: a key that cannot be read, or no room for the copy, stops the run before it starts
    return {
      ...report,
      failed: { id: pending[0].id, message: error instanceof Error ? error.message : String(error) },
    };
  }

  let current: SettingsMigration | undefined;
  try {
    for (const migration of pending) {
      current = migration;
      const source = await adapter.read(migration.from);
      if (source === undefined) {
        report.skipped.push(migration.id);
        continue;
      }
      const moved = migration.transform ? migration.transform(structuredClone(source)) : structuredClone(source);
      if (moved === undefined) throw new Error('the transform returned nothing');
      if (migration.from === migration.to) {
        // The transform's result as it is: it was told to keep every field it does not know
        await adapter.write(migration.to, moved);
        report.ran.push(migration.id);
        continue;
      }
      const target = await adapter.read(migration.to);
      const next = fillMissing(target, moved);
      if (target !== undefined && JSON.stringify(next) === JSON.stringify(target)) {
        report.skipped.push(migration.id);
        continue;
      }
      await adapter.write(migration.to, next);
      report.ran.push(migration.id);
    }
    await adapter.writeMarker({ version, applied: [...applied, ...pending.map(m => m.id)], at: now() });
    return report;
  } catch (error) {
    for (const key of touched) {
      if (copy[key] === undefined) await adapter.remove(key);
      else await adapter.write(key, copy[key]);
    }
    return {
      ...report,
      ran: [],
      failed: { id: current?.id ?? '?', message: error instanceof Error ? error.message : String(error) },
    };
  }
}

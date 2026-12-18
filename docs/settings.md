# Settings survive every update

Avi's rule: every setting carries over through every update, and when settings change shape the code adapts, never him.
This page is how the code keeps that promise. The checks in `pnpm test` enforce it.

## Where settings live

| Store | Where | Owner |
|---|---|---|
| `extension.local` | the extension's `chrome.storage.local` | `src/storage`, `src/background` |
| `desktop.files` | JSON files in `~/Library/Application Support/Ava` | `desktop/src/main` |
| `desktop.window` | the Ava window's `localStorage` | `desktop/src/renderer` |
| `brain.settings` | the `settings` table in Ava Brain's `ava.db` | `companion/src` |
| `brain.records` | `settings_records` in `ava.db`: the extension's shared records, synced both ways | `companion/src/settings` |
| `brain.files` | JSON files in `~/Library/Application Support/Avi Brain` | `companion/src` |

Keys and tokens are not settings. They live in the macOS Keychain (Ava Brain, the app) and in the extension's
encrypted vault, and never in any of the stores above.

Every key in every store is listed in `src/shared/lib/protocol/settings-ledger.ts` (`SETTINGS_KEYS`), with its store,
its kind (setting, connection, state, cache), the code that owns it and the ledger version that added it.

## Changing a setting

- **New key:** add it to `SETTINGS_KEYS` with `since: SETTINGS_LEDGER_VERSION + 1`, raise `SETTINGS_LEDGER_VERSION`, and
  add the key to `settings-ledger.lock.json`. When reading it, fill defaults only where nothing is saved. Spread the
  defaults first and the saved value over them, or use `fillMissing` / `mergeDefaults`.
- **Rename or move:** add a migration to `SETTINGS_MIGRATIONS`: `{ id, version, store, from, to, why, transform? }`.
  - The old key stays where it is. A value already at the new key wins, and the migration only fills the fields it lacks.
  - A `transform` must keep every field it does not know.
  - Moving a value between stores (the extension to the app, say) takes one migration on each side.
- **Change of shape in place:** a migration with `from === to` and a `transform` that returns the value unchanged when it
  already has the new shape.
- **Drop:** move the key to `SETTINGS_RETIRED` with the reason. Its value stays on disk.
- **Never** take a key out of the lock file. The CI step `node scripts/check-settings-lock.mjs` fails a PR that does.

## How migrations run

`migrateSettings` (in the ledger file) runs each store's pending migrations once, at startup, before anything reads
that store:

| Part | Where it runs | When |
|---|---|---|
| Extension | `src/storage/lib/base/base.ts` | every `chrome.storage.local` read in the background waits for `runSettingsMigrations` |
| App files | `desktop/src/main/main.ts` | first thing in `app.whenReady` |
| App window | `desktop/src/renderer/main.tsx` | before the window draws |
| Ava Brain | `companion/src/app.ts` | right after `ava.db` opens, before any route |

Each run:

1. Writes a copy of every key it will touch:
   - Ava Brain: `<data>/settings-backups/`
   - the app's files: `Application Support/Ava/settings-backups/`
   - the window: `ava.settings-ledger-backup`
   - the extension: `settings-ledger-backup`
2. Applies the migrations in order.
3. Records which ones ran in the store itself:
   - `settings-ledger` in the extension
   - `settings-ledger.json` for the app's files
   - `ava.settings-ledger` in the window
   - `settings-ledger:<store>` rows in Ava Brain

Only `createStorage` reads wait for the extension's run. A key read straight from `chrome.storage.local` (a few
background modules do) must have its reader `await runSettingsMigrations(chrome.storage.local)` first before any
migration may move it. A migration whose old key is absent is marked done and does not run again.

If any step fails, every touched key is put back and the marker does not move, so the next start tries again. A key
that is there but cannot be read stops the run before anything is written.

Ava Brain also copies the whole `ava.db` to `before-update/` when a new build first starts (`backup/before-update.ts`).

## Reads that must not destroy

- A JSON file that will not parse is renamed to `<file>.unreadable-<time>` before the code starts empty:
  - `desktop/src/main/durable.ts`
  - `companion/src/data/set-aside.ts`

  The next save then cannot replace what he had.
- A file that is there but cannot be read at all (permissions, a disk error) is never written. `updateDurable` throws
  instead of writing defaults over it.
- Ava Brain never replaces a Keychain key it cannot use. Doing so would lose every connector sign-in sealed with it.
- Ava's own connectors (`brain_connectors` in `ava.db`) gain columns only by `ALTER TABLE … ADD COLUMN` at startup
  (`companion/src/connectors/store.ts`), never by rewriting rows: a connector added by an older build keeps its key
  and choices.
- Records written by a newer build keep the fields this build does not know: `appearance.json` and `fillMissing`.

## The checks

`src/shared/lib/protocol/__tests__/settings-ledger.test.ts`:

- scans the three codebases (`settings-scan.ts`) and fails on a key the code uses that the ledger does not list, and on
  a listed key no code uses (a rename or removal without a migration or retirement)
- fails when any key in the lock has no owner, migration or retirement
- loads `fixtures/settings-history/*.json`: the shapes older builds wrote (taken from real stores, every value made up),
  runs this build's migrations on them and checks every value survives

Ava Brain (`companion/src/__tests__/settings-migrate.test.ts`) and the app (`desktop/src/main/__tests__/settings-migrate.test.ts`)
run the same fixtures through their own stores.

When a release changes settings, add a fixture of the store as the previous release wrote it, with made-up values.

## What is not in a store

macOS keeps Ava's permissions itself: microphone, Calendar, other apps' data, background items. It ties them to the
app's code signature. A build signed ad hoc is a new app to macOS each time, so these come back as questions after
every update. Run `pnpm signing:setup` in `desktop/` once and every later build keeps them (`docs/desktop-app.md`).

## Connections across an update (#12)

What each connection keeps, and what could break it when Ava updates:

| Connection | Kept in | What broke it | Now |
|---|---|---|---|
| Calendar | macOS (TCC), tied to the app's signature | Ad hoc builds: macOS saw a new app each time and took access back | Builds are signed with "Ava Local Signing", so access holds; a loss reads "Allow Calendar again" |
| Obsidian | Ava Brain's `obsidian.json`; the browser's folder handle | The browser folder asks for permission again after a reload; with Ava Brain paired, the browser's vault sat under the Brain picker | Ava Brain's vault survives; a browser that names a vault Ava Brain lost is "needs attention" |
| Ollama / LM Studio | Ava Brain's model setting | Not running, or checked before the extension's local-server rules were in | Waits for the rules; health says "Ollama is not running" with Open Ollama |
| Docker | Nothing of Ava's (Colima or Docker Desktop) | Colima does not start at login | Health says it is down, with Start Docker |
| WhatsApp | `whatsapp/baileys` login files in Ava Brain's data folder | WhatsApp signing Ava out (then the code to scan comes back) | Relinks from saved login on start; a sign-out reads "Scan the code" |
| Browser connectors | The extension's vault | Sign-ins that expire (not an update) | Health lists the ones to sign in again |
| Keys (connector, backup) | Keychain items written by `/usr/bin/security` | Never the app signature: their access list names `security`, not Ava | Kept |

Ava Brain checks every connection every two minutes (`companion/src/connections/health.ts`) and keeps only when
each one last worked (`connection-health` in ava.db). One that worked and then fails two checks in a row files one
Inbox item, "<name> stopped working", which opens Connections; it is closed when the connection works again. Settings
› Connections lists each one, OK or needs attention, with its one fix.

CI proves it: the job "Connections survive an update" runs the previous build to set up every connection with
stand-ins (`companion/src/__tests__/upgrade/connections.ts`), then this build opens the same data and each one must
still be set up and OK, with nothing filed.

# The extension's features in the Ava app

Avi, 2026-11-29: the app is a shell today; its features are to match the extension's one for one, with the **same
settings and the same connections**, in stages that run in parallel. This file is the plan and the rules every stage
follows. `docs/desktop-app.md` is the architecture; this is how the features come across.

## 1. One set of settings, one set of connections

Both the extension and the app talk to Ava Brain, so Ava Brain holds what they share. Neither reads the other's
storage.

- **Settings** (the extension's `chrome.storage` records, e.g. `general-settings`, `personalities`,
  `tracing-settings`): mirrored in Ava Brain's `ava.db`, one row per record with its `updatedAt`. The extension sends
  a record when it changes and takes the app's changes on its tick; the app reads and writes them through Ava Brain.
  The newer write wins, per record. Only records on an allowlist go, and never a secret.
- **Secrets** (model keys, connector tokens): never mirrored. They live in the extension's vault and in Ava Brain's
  Keychain (`KeyStore`). A key reaches Ava Brain only on his click, as the model key does today (D7a).
- **His data** (knowledge, people, tasks, Inbox): Ava Brain's store from D7d (`companion/src/data`), kept current from
  the extension's changes instead of one import.
- **Connections** that already run in Ava Brain (WhatsApp, calendar, Obsidian, MCP tools, agents) are shown and
  changed through Ava Brain's own routes. Ones that live only in the extension (MCP connectors' list) are mirrored
  like settings.
- **Browser-only** (stays in the extension, the app shows status at most): page reading and clicks, tab capture,
  meeting and call recording, wake and ambient listening, tab sign-in, the firewall's page rules.

## 2. How a feature is added (so stages do not collide)

- **Window:** a folder `desktop/src/renderer/views/<feature>/` with `register.ts` calling `registerView` and/or
  `registerSettingsSection` (`views/registry.ts`), and one import line in `views/register.ts`. Do not edit
  `App.tsx`, `rail.tsx`, `main.ts`, `preload.ts` or `shared/ipc.ts` for a feature.
- **Reaching Ava Brain:** `useView(path, schema)` / `callView(path, body, schema)` from `views/ui.tsx`. The path is
  your own route under `/desktop/v1/<feature>/…`; the main process passes it with the desktop token
  (`BrainClient.view`), so no new IPC is needed. Check replies with zod schemas in
  `src/shared/lib/protocol/companion.ts`, in a section titled for your feature.
- **Ava Brain:** a folder `companion/src/<feature>/` with its store and `routes.ts` (auth `'desktop'` for the
  window's routes, `'api'` for the extension's), added in `companion/src/app.ts` with one `server.add(...)` line.
  Tables go in `ava.db` (`avaStore.database`), as `companion/src/data/store.ts` does.
- **Extension:** sending a record or change to Ava Brain goes in `src/background/desktop-remote/` (one file per
  feature), on the existing paired tick; UI only in the feature's own `src/side-panel/<feature>/`.
- **Parts:** `Page`, `Section`, `Row`, `Toggle`, `Status` in `views/ui.tsx`; tokens from `src/ui/lib/theme.css`. Match
  the extension's words and order on each page, so he finds things in the same place in both.
- **Rules that do not change:** anything that sends, posts, deletes, buys or widens access passes the gate (the
  extension's `reviewAction`, Ava Brain's approvals); widening access is his click, never a model's. No secrets in
  logs, files or `storage.local`. New i18n keys in every locale (extension). Tests for the logic, and a screenshot of
  the view in the PR, taken against a test Ava Brain (`AVI_BRAIN_HOME`/`AVI_BRAIN_PORT` and a test `HOME`), never
  his.

## 3. Stages

Wave 1 runs in parallel, one session and one PR (or a short series) each:

| Stage | What | Owns |
|---|---|---|
| **settings** | The settings mirror (§1) and the Settings pages: General, Look (shared with the extension), Personalities, Privacy and tracing, Voice (settings only). About you is edited on the Memory page (#348) | `companion/src/settings`, `views/settings-*`, `desktop-remote/settings-sync.ts` |
| **work** | Inbox, Tasks, People as views; D7d's import becomes live (changes flow both ways, his edits in the app go back to the extension) | `companion/src/data`, `views/inbox`, `views/tasks`, `views/people`, `desktop-remote/brain-import.ts` |
| **knowledge** | Knowledge and memory: search, items, notes, what Ava remembers, on Ava Brain's store | `views/knowledge`, `companion/src/knowledge` (reads `data` through its store, does not change its sync) |
| **models** | Models and providers as in the extension (presets, health, usage), one model choice for both, keys to the Keychain on his click | `views/models`, `companion/src/models`, `desktop-remote/models-sync.ts` |
| **connections** | The Connections page: Ava Brain, WhatsApp, MCP connectors (list, add, tools), Calendar, Obsidian | `views/connections`, `companion/src/connections` |

Wave 2, after wave 1 merges: Workflows and Skills; Workspaces, product profile and growth; Meetings (read and search,
no capture); Help.

**Workflows and Skills** (wave 2): `views/workflows`, `views/skills`, `companion/src/workflows-view` (one `MirrorStore`
per feature in ava.db), `desktop-remote/workflows-{sync,wire}.ts`. Both live only in the extension, so it sends a
picture of each on the paired tick and makes his changes with its own code: a workflow on or off, Run now (unattended,
started as `DESKTOP_RUN_TRIGGER`, so every step that acts waits for his click in the browser's Inbox and no saved rule
lets one through; a Run now older than 15 minutes is not made), a skill on or off, and an edit of a skill he wrote
(his second click; never a built-in or an installed one, never on an older copy, never with hidden characters).
Drafting a workflow, answering its approvals and reviewing an installed skill stay in the browser.

Each stage merges on green CI after a review, then the next build of `Ava.app` (`pnpm package:mac -- --install`)
carries it.

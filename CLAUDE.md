# CLAUDE.md

This file provides guidance to AI coding assistants (e.g., Claude Code, GitHub Copilot, Cursor) when working with this repository.

## This is a fork: Ava Copilot

This repository is **Ava Copilot**, a fork of Nanobrowser at tag `v0.2.0` (remote `upstream`). The sections below are
upstream's guidance and still describe the code accurately. Where they conflict with this section, this section wins.

- What is being built: `docs/spec.md`. Build order, decisions and progress: `docs/task.md`.
- Put new features in new directories (`src/background/threads`, `gate`, `meeting`, `kb`, `skills`) and keep edits to
  upstream files small, so merges from `upstream` stay possible.
- No analytics and no third-party calls other than the configured LLM provider. PostHog was removed.
- `pnpm lint` runs `eslint --fix` over the whole repo and rewrites upstream files. Lint only the files you changed:
  `pnpm exec eslint <paths> --ext .ts,.tsx`.
- `MessageKey` is the intersection of all locales, so a new i18n key must be added to every file in `public/_locales`.
- End-to-end tests: `pnpm test:e2e` builds and runs `e2e/*.e2e.mjs` against the fixture page with a scripted model
  (`e2e/mock-llm.mjs`). They need Chrome for Testing or Chromium, because branded Chrome ignores `--load-extension`.
- A function passed to `page.evaluateInPage` or `ElementHandle.evaluate` runs in the page from its source text. It
  must not use imports, helpers or variables from outside itself. See `src/background/gate/probes.ts`.
- Threads: the background owns all state (`src/background/threads`, Dexie database in `src/storage/lib/threads`).
  The side panel reads the database with live queries and sends commands over its port; it never runs tasks.
  Several threads run at once, each limited to its bound tabs by `BrowserContext.setBinding`.
- In E2E tests, `page.waitForFunction` needs `{ polling: 300 }` when the page is a background tab: it gets no
  animation frames.
- The side panel is per tab (`src/background/threads/tabPanels.ts`): the global panel is disabled, each tab gets
  `sidepanel.html?tab=<id>` when Ava is opened there, and a chat lives on one home tab (map in `storage.session`).
  Open the panel with `openPanelOnTab`/`openPanelInWindow`, never `sidePanel.open({ windowId })`. Chrome only opens a
  panel from a user gesture, so a tab the agent opens shows the chat after one click on the Ava icon. A step that would
  take one of the user's own pages to another site opens a new tab instead (`TabBinding.keepsPage`), unless the user
  chose "Use the current tab" or said "in this tab".
- Meeting notes: `src/background/meetings` (manager) and `src/offscreen` (recorder). Chrome only records a tab the
  extension was invoked on, so the toolbar button opens the panel from `chrome.action.onClicked`; do not switch back to
  `openPanelOnActionClick`.
- Knowledge base: `src/background/kb` (one `KnowledgeBase` in the background owns all writes and an in-memory search
  index; pages send `kb_*` messages and only read the Dexie tables). Chats and meetings are indexed from Dexie
  `updating` hooks on their status in `src/background/index.ts`. The agent reaches it through `kb/shared.ts`, which
  exists so agent actions do not import the thread machinery.
- Skills: Markdown playbooks in `src/storage/lib/skills` (parser, store, built-ins as `.md?raw`) and
  `src/background/skills` (matching, injection, teach mode). They reach the agent only through the browser-state
  message in `agent/prompts/base.ts`. The agent must work with none loaded, and site-specific knowledge goes in a skill,
  never in core code.
- Side panel look: tokens in `src/side-panel/index.css` (`--color-*`, `--primary-rgb`, `--hold-rgb`, `--call-rgb`) and
  `docs/DIRECTION.md`. Amber (`hold`) is only for "waits for the user's click". Components in
  `src/side-panel/components/ai` are ported from AI Elements (Apache 2.0, keep the header notice); `components/ui` holds
  the orbs (MorphOrb, LiveOrb, the dotted ThinkingOrb) and primitives. MorphOrb animates on animation frames, so E2E
  tests bring the panel tab to the front before using it.
- Open tabs: `src/background/browser/tabRegistry.ts` (ages and last use, in session storage) and `src/background/tabs`
  (the site a task names, `find_tab`, the state message's list by site). A person's task may start on, or move to, a
  free tab in any ordinary window; an agent's run stays in the windows it already uses (`TabBinding.anyWindow`).
- Product profile: `src/storage/lib/products` (one per workspace; the owner's Suture seed only under
  `VITE_SEED_PROFILE=avi`) and `src/background/products` (the state-message section, `update_product_profile`).
  Product facts come from there only; an empty field reads "not set" and is never filled with a guess.
- Growth numbers: `src/storage/lib/growth` (Dexie v8) and `src/background/growth` (the product collector for the
  Suture agent API, `metrics_query`, `make_link`). Plain code, no model. A number that could not be read is "no
  reading" with a reason, never 0; the product API token lives in the vault under `product-api:<workspaceId>@<host>`.
- Rounds and check-ins: `src/background/rounds` (`plan.ts` holds the clock rules and the "what changed"
  arithmetic; the tick does one round or one offer). Rounds only read; an offer starts nothing until the user
  approves it in the Inbox. The state is `roundsStore` (`storage.local`).
- Workspaces made and sorted (`docs/pm-desk.md` Part 3): `src/background/workspaces` (`rules.ts` decides, `place.ts` moves and
  undoes, `sort.ts` is the pass; plain code, a light model only suggests names and guesses) and `src/side-panel/workspaces`.
  Every writer of a chat's, meeting's, knowledge item's or task's `workspaceId` also writes `workspaceSetBy`; anything `'avi'`
  is never moved except by his own click. Moves and offers are kept in `storage.local` (`workspacePlacement`), not Dexie.
- Requests that wait for his click in the Ava app (`docs/agent-ui/spec.md`): Ava Brain keeps each ask as a record
  (`companion/src/interactions`, written by `Approvals` through its `record` hook) and the window draws the card from
  it (`desktop/src/renderer/chat/AskCard.tsx`, placed by `chatRows`). Only `interactions.answer` (the window) or his
  typed code settles one; never add a tool that can. `chats.live` still sends `asks` for older windows.
- Helpers (`docs/agent-ui/spec.md` §3.4): `companion/src/helpers` (`manager.ts` starts, limits and ends them; the model
  loop runs one in `Assistant.runHelper`). A helper has only the tools it was given (`envelopeFor`, re-checked by
  `gateTools` on every call), is outside content from its first word, files its requests in its chat (never Always, a
  day at most) and its report comes back as a marked message (`ChatsStore.addFromHelper`), never as his words. Do not
  give a helper a way to start helpers, set jobs or answer a request.
  In the window: `desktop/src/renderer/chat/HelpersCard.tsx` and `helpers-text.ts` (rows under a chat, Open / Stop /
  Message, notices); the can / can't line is made by Ava Brain (`helpers/view.ts`), and a title is always in quotes.
- The live browser card's picture (`docs/agent-ui/spec.md` §3.5): the window says a running task's card is on screen
  (`browser/watch`), Ava Brain passes that in the pull (`watched`), and only then the extension sends about one 960 px
  frame a second (`desktop-remote/hands.ts` `frames`, `live.ts` `frame`). No frame while he has control. Frames stay
  in memory; the last one is kept with its chat (`capabilities/browser-frames.ts`) and never goes to a model.
- A browser step that waits for him, in the Ava app (`docs/agent-ui/spec.md` §3.5): the extension's gate owns the request.
  It goes to Ava Brain with `waiting` (`desktop-remote/hands.ts` `requestFor`), Ava Brain mirrors it as a card
  (`companion/src/interactions/browser.ts`, ids `int_br…`), and his click there is only passed back in the next pull
  (`answers`) to `ThreadManager.answer`, where the first answer wins. Never Always, no typed code, and only chats Ava
  Brain started (`origin: 'brain'`). Giving the page back after a take-over adds `GIVEN_BACK` so the agent looks again.
- Tools (#136): every chat action and voice tool has one row in `src/background/tools/catalogue.ts` (plain title, group,
  effect, needs the screen or a product, one channel only). Each channel's tool list and every "what I can do" text
  (planner, navigator rules, voice, `what_can_you_do`, the routine builder) are made from it in `tools/specs.ts`; a
  prompt never names a tool its channel cannot call. A new tool without a row fails `tools/__tests__/catalogue.test.ts`;
  then run `UPDATE_TOOLS_TABLE=1 pnpm exec vitest run src/background/tools` to refresh `docs/tools.md`.
- Nothing may send, post, submit, delete, publish, buy or change permissions without passing `reviewAction` in
  `src/background/gate/review.ts`. A new action that can do any of these must call it.
- Where each desktop page lives (`desktop/src/renderer/shell/places.ts`): the tree holds only Home, Chat, Inbox, Tasks and
  Knowledge (People, Memory and Meetings are Knowledge's tabs); setup pages and previews are Settings panes, previews under
  Labs with a one-line status. A moved page keeps its id and `setTab` sends it to its pane, so old links still land.
- Appearance (theme, text size, density): one record in `src/storage/lib/settings/appearanceSettings.ts`, applied to a page by
  `useAppearance` (`src/side-panel/layout/theme.ts`) as root `zoom` plus `--density`/`--ui-zoom`. New pages call `useTheme()`; add
  fields to the record, not panel-only CSS. It is meant to carry over to the desktop app (`docs/appearance.md`).
- Voice speed and health: `src/storage/lib/settings/voiceHealth.ts` (measured speeds, the content-free trace),
  `voicePresets.ts` (presets, what each needs, which is recommended) and `voiceDiagnose.ts` (findings from the trace,
  by code, no model); `src/background/voice/engines/health.ts` records each spoken answer, runs "Check this computer"
  and decides the fallback. A local voice measured slower than speech (`TTS_TOO_SLOW_SPEED`) gives way to the system
  voice for answers over one short line, and the Inbox says so; a reading goes stale after 20 minutes (a busy spell
  passes), a check after 3 days. `LocalTts` holds the first sentences back (`headStartSeconds`) so a slow voice speaks
  through instead of stopping at each full stop. Never put words said or heard in the trace. Settings commands must start
  with a prefix in `background/settings/port.ts`.
- Settings survive every update (`docs/settings.md`): every key the extension, the app and Ava Brain keep is listed with its
  store, owner and version in `src/shared/lib/protocol/settings-ledger.ts`. Never rename, move or drop a key in code
  alone: declare a migration (old key → new key, plus a transform that keeps unknown fields) or a retirement, add a new
  key to the ledger and to `settings-ledger.lock.json` (it only grows). Migrations run at startup before anything reads
  settings, back up first and roll back on failure; a default never replaces a saved value, and an unreadable file is
  set aside, never written over. `settings-ledger.test.ts` and its fixtures of older builds enforce this.
- Connection health (#12, `docs/settings.md` "Connections across an update"): `companion/src/connections/health.ts` judges
  each connection (plain code) and files one Inbox item when one that worked stops (`Activity.connectionDropped`, `place:
  'connections'`). A new connection gets a judge there and a seed in `companion/src/__tests__/upgrade/connections.ts`,
  which CI runs in the previous build, so that file may only use what the build before it has.
- Wave 2 (`docs/wave2-plan.md`; rules for changing code in `.claude/skills/avi-conventions/SKILL.md`): features plug in
  through `src/background/registry` and `src/side-panel/registry.ts` from their own `register.ts`, imported in
  `src/background/registers.ts` and `src/side-panel/registers.ts`. Long work is a job (`src/background/jobs/runner.ts`).
  Errors are `AppError`; retries use `withRetry` (`src/shared/lib/{errors,retry}`). Keys live in the vault
  (`@extension/storage` secrets), never in `storage.local`.
- Wave 2 areas: workflows `src/background/workflows` (engine, `spec.ts`, authoring), agents `src/background/agents`,
  connectors (remote MCP) `src/background/integrations`, Inbox `src/background/inbox`, models and usage
  `src/background/models`, local voice engines `src/background/voice/engines` + `src/offscreen/{stt,tts-local}`,
  and the Mac companion "Ava Brain" in `companion/` (own package; `cd companion && pnpm test`) with its client in
  `src/background/companion`. Chats an agent or a routine started (`origin` 'agent' | 'workflow') always ask before
  committing, and the Inbox points the user to the waiting chat.

## Project Overview

Nanobrowser is an open-source AI web automation Chrome extension that runs multi-agent systems locally in the browser. It's a free alternative to OpenAI Operator with support for multiple LLM providers (OpenAI, Anthropic, Gemini, Ollama, etc.).

## Development Commands

**Package Manager**: Always use `pnpm` 10.34.6 (pinned in `package.json`). Use Node.js 24 LTS; any global pnpm 10+ (or `corepack enable`) switches to the pinned version, and `engines` refuses pnpm 9 and npm. `.npmrc` sets `minimum-release-age=4320`, so pnpm refuses package versions published less than 72 hours ago.

**Core Commands**:

- `pnpm install` - Install dependencies
- `pnpm dev` - Start WXT development mode with page HMR and extension reloads
- `pnpm build` - Build the Chromium MV3 extension with WXT
- `pnpm type-check` - Regenerate i18n types and `.wxt/`, then run TypeScript type checking
- `pnpm lint` - Run ESLint with auto-fix
- `pnpm prettier` - Format code with Prettier

**Testing**:

- `pnpm zip` - Build and create an extension zip for distribution
- `pnpm test` - Run unit tests (Vitest)
  - Targeted example: `pnpm test -t "Sanitizer"`

Targeted examples (fast path):
- `pnpm exec eslint src/side-panel/components/ChatInput.tsx` — lint a file without auto-fix
- `pnpm exec prettier --write src/side-panel` — format a directory

**Cleaning**:

- `pnpm clean` - Remove build outputs (`dist/`, `dist-zip/`, `.wxt/`)
- `pnpm clean:node_modules` - Remove dependencies
- `pnpm clean:install` - Clean node_modules and reinstall dependencies
- `pnpm update-version` - Update the version in `package.json`

## Architecture

This is a **single pnpm package** built by **WXT**, with WXT's default layout at the repo root.

### Project Structure

- `wxt.config.ts` - Manifest, Vite settings, aliases, and build hooks
- `entrypoints/` - Thin wrappers importing the background, content, side panel, and options source
- `public/` - Static files copied into the build: icons, `permission/`, `buildDomTree.js`, and `_locales/`
- `src/background/` - Background service worker with multi-agent system
  - `src/background/agent/` - AI agent implementations (Navigator, Planner, Validator)
  - `src/background/browser/` - Browser automation and DOM manipulation
  - `src/background/llm/` - AI SDK provider setup, structured generation, and LLM error handling
- `src/side-panel/` - Main chat interface (React + TypeScript + Tailwind)
- `src/options/` - Extension settings page (React + TypeScript)
- Page access goes through `chrome.scripting` (`public/buildDomTree.js`); there is no manifest content script
- `src/storage/` - Chrome extension storage abstraction (`@extension/storage`); LLM providers and default models are defined in `src/storage/lib/settings/types.ts`
- `src/i18n/` - Internationalization (`@extension/i18n`)
- `src/ui/` - Shared React components and the `withUI` Tailwind helper (`@extension/ui`)
- `src/shared/` - Common hooks, HOCs, and utilities (`@extension/shared`)
- `scripts/zip.ts` - Zips `dist/` into `dist-zip/`

### Multi-Agent System

The core AI system consists of three specialized agents:

- **Navigator** - Handles DOM interactions and web navigation
- **Planner** - High-level task planning and strategy
- **Validator** - Validates task completion and results

Agent logic is under `src/background/agent/`.

### Build System

- **WXT** uses Vite to bundle every entrypoint, including shared code, directly from source
- `@extension/*` imports are aliases to `src/<name>` defined in `wxt.config.ts`; `vitest.config.mts` repeats them, so update both when adding an alias
- **TypeScript** with strict configuration; the root `tsconfig.json` extends the generated `.wxt/tsconfig.json` for alias paths only
- **ESLint** + **Prettier** for code quality

### Key Technologies

- **Chrome Extension Manifest V3**
- **React 18** with TypeScript
- **Tailwind CSS** for styling
- **WXT** with Vite for extension bundling and development
- **Puppeteer** for browser automation
- **Chrome APIs** for browser automation
- **Vercel AI SDK v7** (`ai` + `@ai-sdk/*` providers) for LLM integration, isolated in `src/background/llm/`

## Development Notes

- Extension loads as unpacked from `dist/` directory after build
- WXT uses Vite HMR for pages and reloads the extension for background/content changes
- Load `dist/` unpacked manually; the browser runner is disabled in `web-ext.config.ts`
- Shared code under `src/` is bundled from source, so `pnpm dev` hot-updates it without a rebuild
- Locale edits during `pnpm dev` regenerate the i18n types, and WXT copies `public/_locales` and reloads the extension
- WXT is pinned to 0.21.4 because the config compensates for version-specific behavior; verify these hooks on upgrades
- Background scripts run as service workers (Manifest V3)
- Content scripts inject into web pages for DOM access
- Multi-agent coordination happens through Chrome messaging APIs
- Distribution zips are written to `dist-zip/`
- Use `pnpm dev` for development and `pnpm build` for production; Vite sets `import.meta.env.DEV`.
- Do not edit generated outputs: `dist/**`, `.wxt/**`, `src/i18n/lib/type.ts`

## Unit Tests

- Framework: Vitest
- Location/naming: `src/**/__tests__` with `*.test.ts`
- Run: `pnpm test`
- Targeted example: `pnpm test -t "Sanitizer"`
- Prefer fast, deterministic tests; mock network/browser APIs

## Testing Extension

After building, load the extension:

1. Open `chrome://extensions/`
2. Enable "Developer mode"
3. Click "Load unpacked"
4. Select the `dist/` directory

## Internationalization (i18n)

### Key Naming Convention

Follow the structured naming pattern: `component_category_specificAction_state`

**Semantic Prefixes by Component:**

- `bg_` - Background service worker operations
- `exec_` - Executor/agent execution lifecycle
- `act_` - Agent actions and web automation
- `errors_` - Global error messages
- `options_` - Settings page components
- `chat_` - Chat interface elements
- `nav_` - Navigation elements
- `permissions_` - Permission-related messages

**State-Based Suffixes:**

- `_start` - Action beginning (e.g., `act_goToUrl_start`)
- `_ok` - Successful completion (e.g., `act_goToUrl_ok`)
- `_fail` - Failure state (e.g., `exec_task_fail`)
- `_cancel` - Cancelled operation
- `_pause` - Paused state

**Error Categorization:**

- `_errors_` subcategory for component-specific errors
- Global `errors_` prefix for system-wide errors
- Descriptive error names (e.g., `act_errors_elementNotExist`)

**Command Structure:**

- `_cmd_` for command-related messages (e.g., `bg_cmd_newTask_noTask`)
- `_setup_` for configuration issues (e.g., `bg_setup_noApiKeys`)

### Usage

```typescript
import { t } from '@extension/i18n';

// Simple message
t('bg_errors_noTabId')

// With placeholders
t('act_click_ok', ['5', 'Submit Button'])
```

### Placeholders

Use Chrome i18n placeholder format with proper definitions:

```json
{
  "act_goToUrl_start": {
    "message": "Navigating to $URL$",
    "placeholders": {
      "url": {
        "content": "$1",
        "example": "https://example.com"
      }
    }
  }
}
```

**Guidelines:**

- Use descriptive, self-documenting key names
- Separate user-facing strings from internal/log strings
- Follow hierarchical naming for maintainability
- Add placeholders with examples for dynamic content
- Group related keys by component prefix

### Generation

- Do not edit the generated `src/i18n/lib/type.ts`.
- The generator `src/i18n/generate-i18n.mjs` (re)generates it on `pnpm install`,
  `pnpm type-check`, `pnpm build`, and locale changes during `pnpm dev`.
  Edit source locale JSON in `public/_locales/**` instead.

## Code Quality Standards

### Development Principles

- **Simple but Complete Solutions**: Write straightforward, well-documented code that fully addresses requirements
- **Modular Design**: Structure code into focused, single-responsibility modules and functions
- **Testability**: Design components to be easily testable with clear inputs/outputs and minimal dependencies
- **Type Safety**: Leverage TypeScript's type system for better code reliability and maintainability

### Code Organization

- Extract reusable logic into utility functions or shared packages
- Use dependency injection for better testability
- Keep functions small and focused on a single task
- Prefer composition over inheritance
- Write self-documenting code with clear naming

### Style & Naming

- Formatting via Prettier (2 spaces, semicolons, single quotes,
  trailing commas, `printWidth: 120`)
- ESLint rules include React/Hooks/Import/A11y + TypeScript
- Components: `PascalCase`; variables/functions: `camelCase`;
  directories: `kebab-case`
- Enforced rule: `@typescript-eslint/consistent-type-imports`
  (use `import type { ... } from '...'` for type-only imports)

### Quality Assurance

- Run `pnpm type-check` before committing to catch TypeScript errors
- Use `pnpm lint` to maintain code style consistency
- Write unit tests for business logic and utility functions
- Test UI components in isolation when possible

### Security Guidelines

- **Input Validation**: Always validate and sanitize user inputs, especially URLs, file paths, and form data
- **Credential Management**: Never log, commit, or expose API keys, tokens, or sensitive configuration
- **Content Security Policy**: Respect CSP restrictions and avoid `eval()` or dynamic code execution
- **Permission Principle**: Request minimal Chrome extension permissions required for functionality
- **Data Privacy**: Handle user data securely and avoid unnecessary data collection or storage
- **XSS Prevention**: Sanitize content before rendering, especially when injecting into web pages
- **URL Validation**: Validate and restrict navigation to prevent malicious redirects
- **Error Handling**: Avoid exposing sensitive information in error messages or logs
 - **Secrets/Config**: Use `.env.local` (git‑ignored) and prefix variables with `VITE_`.
   Vite loads `VITE_*` from the repo root.

## Important Reminders

- Always use `pnpm` package manager (required for this project)
- Node.js version: 24 LTS recommended; `package.json` engines sets the minimum (`>=24.11.0`, the first 24 LTS)
- `engine-strict=true` is enabled in `.npmrc`; non-matching engines fail install
- Extension builds to `dist/` directory which is loaded as unpacked extension
- Zipped distributions are written to `dist-zip/`
- Only supports Chrome/Edge 
- Keep diffs minimal and scoped; avoid mass refactors or reformatting unrelated files
- Do not modify generated artifacts (`dist/**`, `.wxt/**`, the generated `src/i18n/lib` files)
  or global configs (`wxt.config.ts`, `tsconfig.json`, `package.json` scripts)
  without approval
 - Run checks before committing: `pnpm type-check`, `pnpm lint`, `pnpm test`,
   and `pnpm build` if applicable
- Vite aliases: `@root` is the repo root, `@src` is `src/`, and `@extension/{storage,i18n,ui,shared}`
  are `src/<name>` (see `wxt.config.ts`). Page code uses relative imports.
  Keep WXT entrypoints thin and reuse existing page/background source.
 - Only use scripts defined in `package.json`; do not invent new commands
 - Change policy: ask first for new deps, file renames/moves/deletes, or
   global config changes; allowed without asking: read/list files,
   lint/format/type-check/test/build, and small focused patches
 - Reuse existing building blocks: `src/ui` components and the page
   Tailwind configs instead of re-implementing

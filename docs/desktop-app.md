# Ava desktop app

Decided 28 Nov 2026. New work lands in the desktop app; the extension keeps being the browser's hands. Epic: see
"Desktop app" on GitHub (links every issue below).

**Changed 28 Nov 2026, Avi's words:** "it shouldn't be browser dependent. This is an agentic app itself. Then the
browser use is an addition that allows the agents to use browser. Then when we bring in computer use, we can plug it
in." So D3 and D7 come first, before every other phase, and §7 says how: Ava's agent loop runs in Ava Brain, which the
app hosts; chat, WhatsApp replies and agents work with the browser closed; the browser (and later computer use) is a
capability an agent calls only when a task needs it.

## 1. Decision

**Shell: Electron. Place: a `desktop/` package in this repo**, with its own `package.json` and lockfile (like
`companion/`).

Why Electron and not Tauri:

| | Electron | Tauri |
|---|---|---|
| Ava Brain (Node: Baileys, MCP SDK, eve, croner) | runs as it is, as a child process of the app on the Mac's Node 24 (§7.1) | needs Node shipped as a sidecar anyway: two runtimes, plus Rust for anything native |
| The React side panel UI | same Chromium the panel was built and tested on (`zoom`, `color-mix`, container queries) | WKWebView on the Mac: a second engine to test every screen on |
| Size | ~100 MB more | small |
| Overlay window for Ava Keys pointers (`docs/ava-keys.md` §7) | transparent always-on-top `BrowserWindow` | possible, Rust |

The size is the only cost, and it is one Mac. The team plan (§6) and `docs/ava-keys.md` §9 already assumed Electron.

Why in this repo: the app reuses `src/shared` (the Ava Brain protocol), the appearance record and its pure functions
(`src/storage/lib/settings/appearanceSettings.ts`), the side panel's tokens (`src/side-panel/index.css`) and
components, and `companion/` itself. One repo keeps one protocol file and one PR per change across all three.

## 2. Architecture

```
Ava desktop app (Electron, desktop/)
├─ main process: window, tray, login item; the only holder of the Ava Brain token
│   └─ Ava Brain ─ today the LaunchAgent (com.avicopilot.brain); from D3 a child process the app supervises
├─ preload: a narrow `window.ava` bridge (contextIsolation on, sandbox on, no Node in the page)
└─ renderer: React, the side panel's look and components, the appearance record applied as on the panel
        │ HTTP 127.0.0.1:47615, desktop token (no Origin header, like eve's internal routes)
        ▼
Ava Brain (hosted by the app from D3): the agent loop, the model and its key, memory, approvals, WhatsApp, agents
   │ capabilities, each called only when a task needs it, each saying plainly when it is not connected
   ├─▶ browser: Ava Copilot extension, paired as today (pulls "use the browser" tasks, runs them on pages, answers)
   └─▶ computer: later, the same shape (a Mac helper that sees and clicks the screen)
```

D1 (the window and its chat relayed to the extension) is built. From D7a the window's chat is answered by Ava Brain's
own loop; the relay stays only as the fallback while no model is set on the Mac. Until D3, Ava Brain is the
LaunchAgent; nothing in D7a needs D3.

D7a is built (#214). Where things live:

- The loop is `companion/src/assistant/loop.ts`. It runs the AI SDK `generateText` with `stepCountIs(10)` against any
  OpenAI-compatible endpoint, and its key is in the Keychain under `ava-model`.
- The page-less tools are in `tools.ts`. The store is `store.ts`: `ava.db` on `node:sqlite`, holding messages,
  memory and settings.
- The seam is `capabilities/capability.ts`. The browser is `capabilities/browser.ts`, with its routes at
  `/v1/capabilities/browser/{pull,done}` (auth `api`).
- The window's model routes are `/desktop/v1/model{,/set}`.
- The extension's side is `src/background/desktop-remote/hands.ts`. Each task becomes a chat with origin `desktop`,
  so `reviewAction` still asks in the panel. A 30-second alarm wakes the service worker so that Ava Brain finds the
  browser again.
- D7b (#229): while the browser is away, his written WhatsApp messages are answered by the same loop
  (`WhatsAppService.setAssistant`, one conversation `wa:owner` whichever of his chat ids a message came on). With
  the browser open the extension answers as before, with its voice, files, edits and quotes, so his chat is never
  split between the two. Voice notes, pictures and files wait for the extension. Approvals are in `companion/src/assistant/approvals.ts`. `send_whatsapp` (with `find_contact`, under
  #206's outreach rules) always asks, with the exact recipient and words and a 4-digit code that expires in 10
  minutes (or by the end of the turn that asked). The ask goes to WhatsApp, or to the window as an `ask` reply.
  Only "YES <code>" in the same conversation approves, checked before his words wait behind the turn that asked;
  three wrong codes drop the ask; with nothing waiting, "yes 1530" is an ordinary message. The limits and "stop" are
  checked before asking, the words are quoted line by line, and a number outside his phonebook is never sent to from
  a tainted turn.
- The app's Settings screen is `desktop/src/renderer/Settings.tsx`. A new capability is one file registered in
  `companion/src/app.ts`, and the loop and the window list it with its status.

- **Auth.** Ava Brain writes a random token to `desktop.token` in its data folder (mode 0600) at every start. The
  app's main process reads it and sends it as a bearer with no `Origin` header. Web pages always send an `Origin`,
  so they cannot use these routes, and a process running as the user can already read Ava Brain's folder (its
  WhatsApp session, its store), so the file widens nothing. The page in the window never sees the token.
- **Chat, from D1.** The window sends a message to Ava Brain's desktop queue; the extension pulls it like a
  WhatsApp message, runs it as a chat (origin `desktop`) with everything Ava has, and sends the answer back; the
  window polls for it. When the browser is closed the window says "Open your browser and I'll answer". This gives
  the real Ava in the window on day one, without porting the agent first.
- **Agent loop, from D7 (now first).** The loop runs in Ava Brain (Node), not in the window: Ava Brain already holds
  WhatsApp, the Keychain, MCP and the workflow engine, and it keeps running when the window is closed. The extension
  shrinks to the browser's hands (tabs, DOM, CDP), paired with Ava Brain as today. See §7.
- **Appearance.** Same record (`theme`, `textScale`, `density`), same `normalizeAppearance`/`appearanceCss`, applied
  as root `zoom`, `--density` and `data-theme`, as `docs/appearance.md` asks. The app keeps its own copy in
  Electron's store until D7 makes it shared; changing it in one does not change the other before that.

## 3. What moves, what stays

| Moves to the desktop app | Stays in the extension |
|---|---|
| The Ava window: chat, Inbox, WhatsApp, Keys (#61), Agents (#38) | Tabs, pages, DOM reading, clicks, CDP, `hover_element` |
| Ava Brain's host: the app starts it, keeps it alive, shows its health (D3) | The side panel, for in-page work and meetings in Chrome |
| WhatsApp setup and abilities (#207) | Meeting recording of a Chrome tab (Chrome only lets the extension do it) |
| From D7, to Ava Brain (which the app hosts): the agent loop, conversations, memory, agents, the page-less gate | The gate for page steps (`reviewAction`) and its cards in the page |

Ava Brain itself does not change shape: the same routes, the same store in `~/Library/Application Support/Avi Brain`,
so the LaunchAgent and the app can be swapped without losing pairing, WhatsApp or config.

## 4. Updates and signing on macOS

- **Now (Avi's Mac only):** the app is built locally and signed ad hoc, like `Ava Brain.app`. First open is a
  right-click › Open once. Privacy permissions (microphone, screen recording, calendar) are tied to the signature,
  and an ad-hoc signature changes every build, so macOS would ask again after each update. To avoid that, the build
  signs with a self-signed "Ava Local" certificate kept in the login keychain (free, made once by a script).
- **To give it to anyone else:** an Apple Developer ID (Apple Developer Program, $99 a year: Avi's decision, not
  bought) for signing, plus notarization (`notarytool`) so Gatekeeper opens it without warnings.
- **Updates:** `electron-builder` + `electron-updater` from GitHub Releases of this repo, once it is signed with a
  Developer ID (the updater refuses an unsigned Mac app). Before that, an update is "pull, `pnpm build`, replace".
- No release to users and no website change until Avi says so.

## 5. Phases

Every phase ships with a short screen demo.

| Phase | What | Issues |
|---|---|---|
| D0 | This document; the epic | — |
| **D7a** | **First.** Ava's own loop in Ava Brain: the model and key on the Mac (Keychain), a page-less tool loop, its store (SQLite), the capability seam with "browser" as the first capability; the window's chat answers with the browser closed | #214 |
| **D7b** | WhatsApp replies from Ava Brain's loop (the extension's WhatsApp bridge becomes optional) | #229 |
| **D7c** | Agents run from Ava Brain: their profiles, schedules and runs move to its store; a run uses the browser only through the capability | #230 |
| **D3** | The app hosts Ava Brain (a child process the app supervises), replaces the LaunchAgent, starts at login, tray icon | #210 |
| **D7d** | The rest of Ava's data (knowledge, people, tasks, Inbox) moves to Ava Brain's store, with a one-time import from the extension | #231 |
| D1 | Scaffold: the app launches, shows the Ava chat (relayed to the extension), Ava Brain's health and WhatsApp state, and applies appearance | new: D1 scaffold |
| D2 | WhatsApp, full abilities, in the epic's order: tool awareness, voice/text on request, then pictures/videos/files, then join code + groups (one access model), then messaging others | #207: #202, #203, #204, #205, #20, #206 |
| D4 | Carry-overs from the extension into the window: Auto mode (#188), live retry countdowns (#189), per-window/per-site conversations (the panel's per-tab chats, #195); hover actions (#190) stay in the extension's navigator and need nothing here | new, one per feature |
| D5 | Ava Keys view: pending requests, live approvals, activity log, agents' off switches | #61 |
| D6 | Agents screen rework, with room the 400 px panel never had | #38 |
| D8 | Signing with a stable certificate, updates, and (on Avi's yes) Developer ID and notarization | new |

D2's WhatsApp work lives in Ava Brain (`companion/src/whatsapp`) and the extension's bridge
(`src/background/whatsapp-remote`) until D7b answers WhatsApp from Ava Brain's own loop; the app shows and sets it.

## 6. The Agents screen (D6, #38)

The extension is still where agents are made and changed; since D7c their schedules run from Ava Brain (§7.6). The screen:

- The extension sends Ava Brain a picture of them (`src/background/desktop-remote/agents.ts`, `buildAgentsSnapshot`):
  state, last and next run, what waits for Avi, the areas each owns and any clash, personality and voice, and the
  newest titles of its own and the team's memory. Every 4 seconds while the window shows the screen, every 20
  otherwise. Ava Brain keeps only the newest, in memory (`companion/src/desktop/agents.ts`).
- His clicks in the window (pause, resume, run now, keep or discard a draft, apply a change, leave an area to its
  owner, a hand edit of name, line and instructions) wait in Ava Brain until the extension takes them, and run there
  with the same service calls, and the same checks, as the panel's buttons. A click the browser has not taken in 10
  minutes is dropped and says so.
- A new agent starts from his words: the screen sends them to Ava in the chat, `create_agent` drafts it, and the draft
  shows on the screen to keep or discard. The editor is the second step.
- Since D7c Ava Brain puts its own runs over the picture (next and last run, running) for the agents it holds, and
  shows those agents from its store when the browser is closed. Run now on one of them runs in Ava Brain at once;
  every other click still waits for the browser.
- The team is drawn as a structure: the lead, the agents that own an area (Ava hands them work in it), the ones that
  work when woken, and who hands work to whom (one agent posts a topic another listens for).

## 7. Ava without the browser (D7 and D3, first)

### 7.1 Where things run

| | Runs in | Why |
|---|---|---|
| The agent loop (model calls, tools, approvals) | Ava Brain | Node, always on, already holds WhatsApp, Keychain, MCP, the workflow engine |
| Ava Brain itself | A child process of the app (D3), on the Mac's Node 24 as the LaunchAgent does today | One Ava Brain per Mac; the same data folder, so pairing and WhatsApp survive the swap |
| The window | Electron renderer, talking to Ava Brain with the desktop token | Unchanged |
| Pages | The extension, only when the browser capability is called | Chrome's tabs, DOM and CDP only exist there |

The loop is the AI SDK's tool loop (`generateText` with tools and a step limit, as `src/background/llm` already uses),
not the navigator: the navigator reads a page on every step, which a page-less run does not have. eve stays what it
is (sandboxed coding sessions).

### 7.2 The model and its key

Ava Brain keeps the model choice and its key itself: the key in the macOS Keychain (`KeyStore` with persist), never
in a file, a log, a queue or `storage.local`. D7a: he types it in the app's Settings (the window hands it to the main
process, which sends it to Ava Brain with the desktop token; the page keeps no copy). Copying the key the extension
already has is a later option, only on his click in the extension, over the paired connection, never requested by
Ava Brain, and it leaves the extension's copy as it is. Until a model is set, the window says so in plain words with
the button that does it.

### 7.3 The capability seam

A capability is something outside Ava Brain that an agent may use for a task: the browser now, computer use later.

```ts
interface Capability {
  id: string;                          // 'browser' now, 'computer' later: adding one adds a file, not a type change
  label: string;                       // "your browser", "your screen"
  status(): { connected: boolean; detail: string };   // detail says how to connect it when it is not
  tool: { name: string; description: string; input: ZodType };  // one coarse tool: "use_browser" { task }
  gate: string;                        // how its own actions are approved; required, or it is not registered
  maxConcurrent: number;               // the browser may run a few tasks; a screen runs one
  timeoutMs: number;                   // a task not answered in time ends with a plain "it did not answer"
  run(input, context): Promise<{ ok: boolean; answer: string; files?: { name: string; path: string }[] }>;
}
```

- The loop offers a capability's tool on every turn, with its status in the description, so the model knows it is
  there and whether it can be used now. Called while not connected, it answers at once with `detail` ("Your browser
  is not connected: open Chrome with Ava Copilot, then ask again"), and Ava says that to him. It never waits silently.
- **Browser:** `use_browser { task }` queues the task in Ava Brain; the paired extension pulls it (as it pulls desktop
  messages today), runs it as a chat of its own with the navigator, its tools and its gate, and posts the answer
  back. Connected means the extension pulled in the last 15 seconds; while paired the extension keeps that pull alive
  across service-worker sleep (an alarm wakes it), so an open but idle Chrome still counts. A task expires after
  5 minutes with "your browser did not answer".
- Everything a capability answers is untrusted: it is what a page or the screen said (7.4).
- **Computer (later):** `use_computer { task }`, the same shape, served by a Mac helper. Nothing else changes.
- Anything that sends, posts, deletes, buys or changes permissions still passes the gate where it runs: the
  extension's `reviewAction` for page steps, Ava Brain's own approval for its page-less tools (7.4). A capability
  without a gate (`gate`) is not registered.

### 7.4 Tools, approvals and the store

- Page-less tools in Ava Brain from D7a: web reading (`publicFetch`), memory (remember, recall), the time, the
  calendar (Ava Brain's own), WhatsApp messages to others (the outreach rules of #206), and each capability's tool.
  His knowledge, people, tasks and Inbox are in Ava Brain from D7d (7.9), imported on his click.
- Untrusted content: once a turn has read the web, a capability's answer or a message from someone else, every tool
  that sends, posts or deletes asks in that turn, whatever was allowed before.
- Approvals: a page-less tool that sends asks first, every time (no "Allow every time" in Ava Brain until this is
  revisited), in the place the request came from: a card in the window's chat, or on WhatsApp a message to his own
  number naming the action, with a 4-digit code that expires in 10 minutes ("reply YES 4821"). A bare "yes" approves
  nothing; a code approves only its own request. Anything that widens access (a new person, a new rule, a key) is
  his click in the window only, never a WhatsApp reply. Nothing an outsider sent can approve.
- Store: Ava Brain's data folder, `ava.db` (Node's built-in `node:sqlite`, no new dependency): conversations, messages,
  memory notes, approvals and, from D7c, agents and runs. Never a key.

### 7.5 What "done" looks like for step 1

With Chrome quit: the window's chat answers (D7a); a WhatsApp message to Ava is answered (D7b); a scheduled agent
runs (D7c); a task that needs a page answers "your browser is not connected" and works as soon as Chrome is open.
From D7d, Ava answers about his knowledge, people, tasks and Inbox as of his last import (7.9); before an import it
says so and names the button. With Chrome open, nothing he uses today stops working.

### 7.6 Agents from Ava Brain (D7c)

- The extension sends Ava Brain its created browser agents (name, instructions, on or off, schedules, steps and runs
  a day) when one changes and every minute (`src/background/desktop-remote/brain-agents.ts`, `/v1/agents/sync`).
  Ava Brain keeps them in `ava.db` (`companion/src/agents/store.ts`) with each schedule's next time and its runs.
- Ava Brain runs their schedules on its own clock (`companion/src/agents/runner.ts`, croner, checked every 30 s):
  one run per agent at a time, two at once, its runs a day kept, and a time missed by more than two hours skipped.
  While it has no model its times pass without a run (the extension runs them). After a restart it runs only the
  missed times the extension still left to it (until 3 minutes after the last sync); later ones the extension ran.
- A run is one turn of Ava's loop with the agent's instructions (`Assistant.runAgent`): no history, counted as outside
  content from the start, and no tool that sends or deletes (no WhatsApp to others, no `forget`). A page goes through `use_browser`, whose
  steps that send, post or delete wait for his click in the panel (`reviewAction`); with Chrome closed it ends the run
  saying the browser is not connected; a step waiting for his click is also said on WhatsApp when it is linked. The
  answer is kept with the run and shown, in a line, as its last run on the Agents screen.
- Ava Brain answers with the agents it holds (none while it has no model) and the schedule times it ran lately. Each
  schedule firing in the extension asks Ava Brain fresh first and leaves the run to it when it holds the agent or
  already ran that time; after 3 minutes without an answer (Ava Brain closed) they run in the extension
  again, as before. Pages, Inbox items, topics and meetings still wake agents in the extension.
- Known edges: if Ava Brain stops between syncs, a time in the next 3 minutes runs nowhere unless Ava Brain is back
  within two hours; if the extension cannot reach a running Ava Brain for over 3 minutes, both may run one time.
- Not yet: making and changing agents in Ava Brain (the extension stays the editor until D6), cost caps per agent in
  Ava Brain (it keeps runs a day and steps, not dollars), agents sending WhatsApp messages, and the agents' memory.


### 7.7 The app hosts Ava Brain (D3)

- `desktop/src/main/host.ts` (`BrainHost`) runs Ava Brain as a child of the app, with the program, arguments,
  folder, variables and log the LaunchAgent used: it reads them from `com.avicopilot.brain.plist` (`plutil`) once
  and remembers them in the app's data folder (`brain-host.json`); a plist installed again later wins over that. Same Node, same "Ava Brain.app" launcher (so
  macOS keeps Calendar permission), same data folder, so pairing and WhatsApp carry on.
- First run: the LaunchAgent's Ava Brain is stopped (`launchctl bootout`, waiting until it is gone) and its plist is
  moved into the app's data folder, so it does not start at login; the app itself opens at login instead.
- One Ava Brain per Mac: the app never starts one while something answers on the port, and looks again every
  30 s. A second Ava Brain could not listen anyway, and fails before WhatsApp starts.
- A child that stops is started again after 1, 2, 5, 10, then 30 s; five stops in two minutes and the tray says it
  stopped, with Restart. Closing the window keeps Ava in the tray; Quit stops Ava Brain (SIGTERM to its process
  group, so the launcher and its node both get it; SIGKILL after 20 s, as launchd does). A program or folder that is
  not there any more says so, rather than counting as a stop.
- The tray: Ava Brain's state in a line, Open Ava, Restart Ava Brain, "Give Ava Brain back to the LaunchAgent"
  (the plist goes back and is loaded; the app stops taking it over until "Run Ava Brain in the app"; if the LaunchAgent
  does not start, Ava Brain stays in the app), and Quit.
- If the app itself crashes or is force-quit, Ava Brain (its own process group) runs on; the next start sees it
  answer and leaves it be ("running outside the app"). Quit from the tray is the clean stop.
- Not yet: Ava Brain bundled inside the app (it still runs from the companion folder the LaunchAgent pointed at;
  D8 with signing), and a Node of the app's own.

### 7.8 A local Ava.app

`cd desktop && pnpm package:mac` (scripts/package-mac.mjs) makes `desktop/out/Ava.app`; `-- --install` also puts it in
`/Applications`, replacing only an `Ava.app` the script made (bundle id `com.nexprove.ava`).

- No packager and no download: it copies the `Electron.app` already in `node_modules`, renames it and its four
  helpers to Ava (Chromium finds helpers by the main executable's name), puts `dist/` in `Contents/Resources/app`
  (everything is bundled there, so no `node_modules`), makes the icon from `public/icon-128.png`, and signs it with
  the best certificate it finds (§7.10), ad hoc when there is none.
- Its settings folder is `~/Library/Application Support/Ava`, the same as `pnpm start`.
- Built on this Mac, it carries no quarantine flag, so Finder and Spotlight open it with no warning. A copy that
  came from somewhere else (AirDrop, a download) is quarantined: macOS refuses an ad-hoc app the first time, and
  System Settings › Privacy & Security › "Open Anyway" lets it in, once.
- Opening it is the D3 hand-over (§7.7): the first open takes Ava Brain over from the LaunchAgent.
- After a pull: `pnpm package:mac -- --install` again (quit Ava from the tray first).
- Windows and Linux: not built. Electron runs there, but Ava Brain is Mac-only today (the Keychain through `security`,
  the LaunchAgent, `plutil`/`launchctl` in the host). Each needs a key store (Credential Manager, libsecret), a way to
  start at login, a host without launchd, and a packager (`electron-builder`: NSIS on Windows, AppImage/deb on Linux).

### 7.10 Signing and updates (D8, #215)

Signing (`desktop/scripts/signing.mjs`), in this order:

1. `AVA_SIGN_IDENTITY`, when set. `AVA_SIGN_KEYCHAIN` names a keychain file to look in (a build machine's, a test's).
2. A **Developer ID Application** certificate in the Keychain. This is Apple's certificate, from the paid Apple
   Developer Program. Signing adds the hardened runtime, a timestamp and `scripts/entitlements.mac.plist` (V8's JIT,
   the microphone). With `AVA_NOTARY_PROFILE` (an `xcrun notarytool store-credentials` profile) it is also notarised
   and stapled, so a downloaded copy opens with no warning.
3. **Ava Local Signing**, the self-signed certificate `pnpm signing:setup` makes once per Mac. It goes in the login
   Keychain, valid ten years. macOS asks for his password once to trust it for code signing, for his user only.
   - macOS keeps Ava's permissions from one build to the next.
   - Updates can be checked against it.
   - Gatekeeper still asks once for a copy that came from another Mac.
4. Ad hoc. Runs on this Mac only, loses its permissions on each build, and takes no updates.

What an update keeps: macOS remembers Ava's permissions (microphone, Calendar, other apps' data such as
Docker's, background items) against its designated requirement. An ad hoc one names the build's own hash, so every
build is a new app to macOS and he is asked again. `pnpm package:mac` says which way a build goes and refuses to put an
ad hoc build over a signed one (`AVA_ALLOW_AD_HOC_INSTALL=1` forces it). His choices live outside Ava.app, in
`Application Support/Ava` (`src/main/durable.ts`: a new build's defaults fill only what he never set, a file that
cannot be read is set aside, never written over) and `Application Support/Avi Brain` (ava.db is copied to
`before-update/` the first time a new Ava Brain build starts; the last three are kept). A Keychain read that fails is
never taken for a missing key, so a busy or locked Keychain cannot replace the key his connector sign-ins are sealed
with.

Releases (`pnpm release:mac`, `scripts/release-mac.mjs`):

- Packages and signs Ava.app; refuses ad hoc.
- Writes `out/release/Ava-<version>-mac-<arch>.zip` and `latest-mac.json`: version, arch, file, size, SHA-256, the
  SHA-256 of the signing certificate and, for a Developer ID, its Apple team.
- `-- --publish` makes the GitHub release `ava-app-v<version>` with both files, tagged on the built commit (which must
  be committed and pushed), and leaves the repository's "latest" release as it is. That is publishing: only on Avi's
  yes.
- Raise `version` in `desktop/package.json` first: installed copies only take a newer version.

Updates in the app (`src/main/updater.ts`, rules in `src/main/update-rules.ts`, Settings › Updates):

- **Looking.** A minute after opening, then twice a day, unless he turns it off; or "Check now". Ava asks
  `api.github.com` for the repository's releases tagged `ava-app-v*`. It is a plain GET that sends nothing about him.
  It takes the newest release that is not a draft or prerelease, has a zip for this Mac, and comes from GitHub's own
  hosts over https.
- **Installing.** Only on his click ("Install Ava x.y.z and restart"). Ava checks, in order:
  - the manifest fits the release;
  - it is signed by the running app's signer: the same certificate or, for a Developer ID (whose certificate Apple
    renews), the same Apple team, checked with `anchor apple generic`;
  - the download has the stated size and SHA-256;
  - the unpacked app is `com.nexprove.ava` at that version. Once copied beside the running app, it passes
    `codesign --verify --deep --strict` and has the same signer.

  The swap waits until Ava has quit the usual way, so a hosted Ava Brain stops cleanly and no helper starts from a
  half-replaced app. A small detached shell then moves the old app aside and the new one in, putting the old one back
  if a move fails, and opens Ava. Leftovers of a swap cut short are removed at the next start.
- **Moving between certificates.** Going from "Ava Local Signing" to a Developer ID changes the signer: that one
  update is installed by hand (`pnpm package:mac -- --install`), and later ones then come through Settings.
- **When it refuses.** An Ava signed ad hoc, or run from source, says why it cannot update.
- **Ava Brain** is part of the app's update since §7.11: it is inside Ava.app. A Mac that still runs it from a
  LaunchAgent he chose to keep updates it with `install-launchagent.sh`.

### 7.11 One app: install, open, done

What Avi asked for (30 Nov), with his correction the same day: both stay self-sufficient. The extension keeps
working on its own exactly as it does today, with its own settings, models and connections; nothing in it is removed
or waits for the app. Ava.app is complete on first open, and does more than the extension (connections handled in
the app). When the app is installed, the extension can take settings and connections from it; without it, nothing
changes. Ava.app is the one product for the Mac. He installs it, opens it, allows what macOS asks, and
everything is ready. Ava Brain is part of it, not something set up apart. The Chrome extension only gives Ava the
browser. What is left to him is his API keys and, if he wants, his own folders.

What it was before: Ava Brain ran from a checkout of the repository (`pnpm install`, `install-launchagent.sh`, a
LaunchAgent and Homebrew's `node`). The extension's setup list showed that terminal command, and pairing needed a click.

The plan:

1. **Ava Brain inside Ava.app.** `pnpm package:mac` builds Ava Brain and its agent, and puts them in
   `Ava.app/Contents/Resources/brain` (`dist/`, the agent's `.output/`, a flat production `node_modules`).
   - Ava runs it with its own Node: Electron's binary with `ELECTRON_RUN_AS_NODE=1` (Node 24, with `node:sqlite`).
     Nothing is needed on the Mac beforehand: no Node, no pnpm, no checkout.
   - eve starts from `process.execPath` too, so it uses the same Node.
   - macOS sees one app. Its permissions (Calendar, microphone) belong to Ava.
   - Data stays where it was (`~/Library/Application Support/Avi Brain`), so pairing, WhatsApp and settings carry on.
   - The app is signed and read-only, so eve runs in `<data>/eve` and keeps its store there. At each start it gets a
     fresh copy of the agent and its build (eve does not follow links for those), plus a link to the packages.
   - Ava Brain's native modules are signed one by one before the app, so a Developer ID build notarises. They are
     built for the Mac that packages the app (Apple silicon here).
   - An existing LaunchAgent is still stopped and put aside the first time, as in §7.7. The app then runs the copy
     inside itself, not the repository's. "Give Ava Brain back to the LaunchAgent" stays for anyone who wants that,
     and a Mac where he chose it keeps the LaunchAgent's Ava Brain until he picks "Run Ava Brain in the app".
2. **Folders made for him.** On first open Ava makes and shows its folders. None needs choosing:
   - Ava's data: `~/Library/Application Support/Avi Brain`, private (0700).
   - Ava's files: `~/Documents/Ava`, for what Ava saves for him.
   - Recordings: `~/Movies/Ava recordings`.
   - Logs: `~/Library/Logs/Avi Brain`.

   No folder is shared with WhatsApp or anything else by default. Widening access stays his click.
3. **One "Get Ava ready" screen** on first open, and from Settings. Each row shows its real state, and a row that is
   done says so:
   - Ava Brain: running.
   - Folders: made, each with Show in Finder.
   - Microphone: asks macOS.
   - Calendar: asks macOS, through Ava Brain.
   - Model: ready, or one place to type a key.
   - Chrome extension: connected, or how to get it.

   "Allow everything" asks macOS for each permission in turn. Every prompt is macOS's own, so his clicks stay his.
4. **The extension stays as it is.** Pairing is still his click ("Pair with Ava Brain on this Mac", no code). Pairing
   by itself was tried and dropped. Something else could listen on Ava Brain's port and pretend to be it, a paired
   Ava Brain can ask Chrome for a key (step 5), and two browsers would keep taking the pairing from each other.
   - If Ava Brain does not answer, the setup list offers "Open Ava", which opens `ava://open` (Ava.app registers the
     scheme). Beside it is a Terminal command that works from scratch for a Mac without the app: a fresh clone, then
     `install-launchagent.sh`. The old command named a `<ava-copilot>` folder that does not exist.
5. **A model that works, chosen for him.** When no model was ever set on the Mac, and the extension's main model is a
   cloud model whose key Chrome keeps, Ava Brain asks the paired extension for that key once and uses it. This is
   #252's "Use the key from Chrome", done for him. It is tried once per model and says in Settings what it did. It
   never replaces a model he chose, nor undoes "forget the model".

**Fixed where he is.** A chat that cannot answer because of Ava's model never sends him away. With no model set, or
when an answer failed on the model (refused key, unknown model, an address that does not exist), Ava Brain marks the error reply `fix: 'model'` (`turnErrorFix` in `assistant/loop.ts`). The window then shows
the model form right under it, with the key Chrome already has as a choice. Saving asks his last message again. A busy or
failing provider, a dropped connection or a chat too long for the model is not marked, because the same model would
answer once that passes. With a chat going and no model (the browser answers), the form waits behind one button. The header has one Back for the whole window: it
returns to the page he came from, wherever that was (the sidebar, Help, the chat's buttons). A page's own detail keeps
its own Back.

Not in this step:

- The extension taking settings and connections from an installed Ava.app, and connections handled in the app. The
  second is §7.12; the extension keeps its own either way.

- The website's install steps (`site/`). Changing the site deploys it, so that waits for his OK.
- `ava-brain keys install`. It writes the Node path into the masker, and Ava's binary is not a plain `node`.
- Docker for sandboxes. It stays optional, and Settings says when it is missing.

### 7.12 Connections in the app

The step after §7.11. Ava.app gets connectors of its own, so Ava on the Mac can use a service's tools with Chrome
closed. The extension's connectors stay exactly as they are and keep working without the app. The Connections page
shows both: "Connectors in Ava" (this Mac's, run by Ava Brain) and "Connectors in Chrome" (the browser's, mirrored as
before, changed by the browser).

- **Adding one.** He gives a name and the server's MCP address. Like the browser, the address is https (or
  http://localhost), has no name, password, `?` or `#` in it, and adding it is his second click. Sign-in is one of:
  - none;
  - a token he pastes;
  - "Sign in with the service". Ava Brain opens the service's sign-in page in his default browser (OAuth 2.1 with PKCE,
    the service's own page). The service sends him back to Ava Brain on this Mac (`http://127.0.0.1:47615/v1/connectors/callback`).
    Ava Brain checks the one-time state and trades the code for tokens. A sign-in not finished in 15 minutes is
    forgotten.
- **Secrets.** Tokens and sign-ins are kept encrypted (AES-256-GCM) in `ava.db`, under one random key in the macOS
  Keychain. They are never sent to the window, the extension or a log. The window only sees whether one is saved.
  Renewing a sign-in happens by itself. When renewal fails, the connector says "Needs sign-in" and nothing opens
  without his click.
- **Tools.** Each tool is Off, Ask first or Always allow, as in the browser. A new tool, or one whose name,
  description or inputs changed since he chose, is Off until he looks again. A server calling a tool read-only is
  shown, never trusted. Allowing more is his second click.
- **Using them.** Ava's chat in the app and on WhatsApp gets one tool, `use_connector`, listing the tools he allowed.
  - Always allow: runs.
  - Ask first: Ava asks with the tool, the service and the exact inputs, and his YES with the code allows that one
    call (§7.4). An agent run cannot ask, so it is refused. A turn that read a web page cannot ask either; he asks
    again in his next message.
  - Off, or anything not listed: refused.
  - Ask first shows the inputs whole: inputs too long to show are refused, not cut.
  - What a tool returns is outside content (a stranger's email can be in it): after it, the turn may not use another
    connector or a capability, as after a web page (§7.4's rules).
  - Ava Brain reaches the connector's own address as he typed it; any other address a server names (its sign-in
    server) must be public https, so a server cannot point Ava Brain at this Mac or the local network.
- **Not in this step.** The extension taking connections from the app (§7.13), and the local `mcp.json` servers
  shown in the app.

#### 7.12a The generic connector manager (December 2026)

Any MCP server can be added the same way, hosted or on this Mac. Code: `companion/src/connectors` (`hub.ts`,
`risk.ts`, `names.ts`, `redact.ts`), window: `desktop/src/renderer/views/connections/BrainConnectors.tsx`.

- **Where it runs.** A web address speaks Streamable HTTP; a server that answers its first POST with 404/405 is
  tried again over the older SSE. A program on this Mac (stdio) runs inside the same file fence as `mcp.json`'s
  servers (`mcp/sandbox.ts`), never without one (no `sandbox-exec`, no program), with the safe environment only.
- **Sign-in.** None, a token (sent as `Authorization: Bearer`), a key in a header he names (`X-API-Key`; headers the
  transport owns are refused), or OAuth 2.1 with PKCE as above. A program gets its key in a variable (`MCP_TOKEN` by
  default; `PATH`, `NODE_OPTIONS`, `DYLD_*` and the like are refused). Pointing a connector at a new address or program,
  or moving its key to another header, forgets the key and his tool choices.
- **Names.** Each connector gets a prefix from its name, kept for good (`nexmail`, then `nexmail_2`), and the model
  calls `<prefix>__<tool>`, so two servers' `search` never collide.
- **Always asks.** A tool may not be set to Always allow, and asks first whatever was saved, when: he ticked "Always
  ask"; the service flags it `requires_confirmation`; its annotations say `destructiveHint` or do not say
  `readOnlyHint`; or its name or title says send, reply, publish, delete, pay and the like. Every rule only adds an
  ask; a tool's description is never read for this, and reaches the model quoted on one line as "the service's own
  words". The ask is the window's approval card, without Always.
- **Limits and errors.** Every request is held to 60 s, with a hard stop on top. A call cut off says it may or may not
  have run (`unknown_outcome`) and is never retried by itself. The model gets `{ ok, error: { kind, retry }, answer }`.
- **What he sees.** Status, each tool's inputs schema and why it asks, and the last 50 calls (when, tool, outcome, how
  long; never inputs or answers, kept in memory only). Keys are replaced by `[hidden]` wherever a server echoes them,
  in answers, errors and the log.
- **Suggested.** NexMail (`https://app.nexmail.nexprove.com/api/mcp`, sign in with NexMail, or a `mgw_…` key from
  NexMail › Settings › Credentials as a token) and Desk (`https://nexprove-desk.vercel.app/api/mcp`, sign in with
  Desk only; its tools read `desk__lead_list`).
- **Versions.** The window and Ava Brain ship together in Ava.app. An older window cannot read a list that holds a
  "header" connector and shows the list as not loaded until it is updated.
- **Stored.** New `brain_connectors` columns (`slug`, `transport`, `command`, `header_name`, `confirm`) are only ever
  added at startup; a row from an older Ava Brain reads the same and gets its prefix once.

### 7.13 The extension takes connections from the app

The step after §7.12. When the extension is paired with Ava Brain (the app is installed), Ava's own connectors show up
in the extension's Connectors by themselves, so he never sets a service up twice. Without the app nothing changes: the
extension's own connectors work as before, and nothing waits for Ava Brain.

- **What comes across.** Each of Ava's connectors becomes a connector in the extension ("Ava", kind `companion`, id
  `ava-<id>`), with its name, its state and the tools he allowed in the app. A tool he set to Ask first or Always
  allow arrives with the same choice; a tool that is Off in the app does not come at all. It is put in every
  workspace that exists when it first arrives; he can narrow that in the extension.
- **No secret moves.** The extension never gets a connector's token or sign-in. Its calls go to Ava Brain
  (`/v1/ava-connectors/call`, paired browsers only), which runs them with the sign-in it keeps.
- **The stricter choice wins.** A call needs both: the extension's own policy and gate as for any connector, and the
  app's choice, which Ava Brain checks again at every call. A tool that asks first in the app runs only when the
  extension asked him (its gate's click); otherwise Ava Brain refuses it. A Chrome "always allow" rule of his counts
  as asked. Each call carries Ava Brain's hash of the tool as listed; a tool that changed in the app since is refused.
  When the browser is no longer paired, or Ava Brain refuses its token, the app's connectors are removed from here.
- **Kept in step on the paired tick.** Names, states and tools follow the app. A connector removed in the app goes
  from the extension. One he removes in the extension stays away until he adds it in the app again (as a new one).
  Ava's connectors are not sent back to the app as "Connectors in Chrome".
- **Signing in** stays in the app: the extension says "Sign in to it in the Ava app".

### 7.14 Ava stays on

On 1 December at 23:00:36 macOS force-killed Ava (`runningboardd`: "termination reported by launchd (2, 9, 9)", a
SIGKILL). The Mac did not restart and nothing crashed. A SIGKILL cannot be caught, and a normal quit left no line in
any log either, so the next morning Ava was simply gone and WhatsApp went unanswered.

- **A diary.** `~/Library/Logs/Ava/app.log` (`src/main/applog.ts`) records when Ava opened (and whether at login), when
  it quits, signals, a window or helper that ended, and Ava Brain restarting or failing. Ava Brain's own log now says
  "Ava Brain stopping" with the signal. No words he typed, no keys.
- **One Ava.** A second copy hands over to the first (`requestSingleInstanceLock`) and leaves.
- **A watcher.** `Contents/Library/LaunchAgents/com.nexprove.ava.keepalive.plist` runs `dist/watch.cjs`
  (`src/main/watch-node.ts`, `watch.ts`) with Ava's own program as plain Node (`ELECTRON_RUN_AS_NODE`): no app, no
  window, no Dock icon, so macOS never takes it for Ava and `open` starts the real one. It trusts the pid in the mark
  and that pid's executable, not anyone's command line. Ava writes `running.json` in its data folder
  when it opens and removes it when he quits. A mark with no Ava running means it stopped without a quit, and the
  watcher opens it again in the background (`open -g`), at most three times in ten minutes. macOS keeps the watcher
  itself running (KeepAlive).
- **Settings › Startup.** One switch, on by default: open Ava at login (`mainAppService`) and register the watcher
  (`agentService`). It shows what macOS reports; an ad hoc build may need his OK in System Settings › General › Login
  Items & Extensions. Off turns both off.
- Ava Brain dying on its own was already handled: the app starts it again (`host.ts`, five stops in two minutes and it
  waits for his click).

### 7.9 His data in Ava Brain (D7d)

- On his click ("Import into Ava Brain", in the extension's Ava Brain settings, only while paired and online), the
  extension sends its knowledge (each item's chunks joined), people, tasks and Inbox to `POST /v1/data/import`
  (auth `api`): the newest 5,000 of each kind, in parts of up to 200 items and 3 MB, each text cut to 12,000
  characters; knowledge is read one item at a time. Parts wait aside in `data_staged`; the last part of a kind swaps
  them in for what the last import brought, in one transaction, so an import that stops half way leaves the earlier
  one as it was, and a second click brings it up to date. Nothing runs on a timer.
- Ava Brain keeps them in `ava.db` (`data_items`, `companion/src/data/store.ts`) and Ava has `search_knowledge`,
  `find_people`, `list_tasks` and `read_inbox`. Their words came from pages, meetings and other people, so reading
  them taints the turn (7.4): a send after it asks with a code, whatever was allowed before.
- `add_task` and `set_task_status` keep tasks of Ava's own in Ava Brain (ids `ava-…`), which an import never replaces.
  An imported task is the extension's: Ava's tools do not change it.
- After his first click the copy stays current (docs/desktop-port.md §3, "work"): on the paired tick, at most every 10
  seconds, the extension sends what changed since the last tick by `updatedAt` (`POST /v1/data/changes`, in parts),
  and, when the set of ids changed, every id it has, so a deletion reaches Ava Brain too. The cursor and the ids' hash
  are kept in `storage.local` (`brain-data-sync`); an import made by an older version starts it from the beginning.
- The window's Inbox, Tasks and People read that copy (`/desktop/v1/{inbox,tasks,people}/…`). His edits there on an
  imported item (a task opened, done or dropped; an Inbox item read, unread or done) show at once and wait in
  `data_edits`; the extension takes them on its tick (`POST /v1/data/edits`), applies them through its own stores
  (`taskStore.setStatus(…, 'avi')`, the Inbox's `markDone`/`markRead`/`markUnread`), and says which it applied; a
  refused one (the item is gone) puts the extension's copy back. An approval is never marked done from the window: it
  is answered in the browser's Inbox, where the gate is.
- The window's Knowledge (`/desktop/v1/knowledge/…`, `companion/src/knowledge`) reads the same copy and Ava Brain's
  memory: Ask sends a question to Ava's chat, Saved searches his notes, meetings, chats and pages (each opens to its
  full text; links open only for `https:`), and Remembered lists what Ava keeps about him, each with Forget. Knowledge
  is read-only in the window: it changes in the browser and arrives with the next tick.
- The window's Meetings (`/desktop/v1/meetings/{list,item}`, `companion/src/meetings`, docs/desktop-port.md wave 2) are
  his meeting notes, read and searched only: recording, joining a call and changing a note stay in the browser. After his
  import, the extension sends finished meetings on its tick, at most every 30 seconds (`POST /v1/meetings/changes`,
  `src/background/desktop-remote/meetings-sync.ts`): the note, its action items and tasks said on the call with the
  board's status, follow-ups, and the transcript cut to 120,000 characters (the view says so). A meeting record has no
  `updatedAt`, so a fingerprint per meeting (`brain-meetings-sync` in `storage.local`) says what changed; every id goes
  when the set changed, so a deleted meeting leaves too, and when Ava Brain holds another number than were sent (a new data
  folder) all go again. Before an import (or after Ava Brain was reset) it keeps none. The newest 2,000 are kept, in the
  `meetings` table; search finds meetings holding every word, in SQLite.
- Not yet: Ava's own tasks reaching the board, and adding or editing items (other than their status) in the window.

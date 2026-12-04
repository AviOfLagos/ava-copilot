# Extension ↔ Ava app parity

The checklist for "everything the extension does works in the Ava app too" (Avi, 2026-12-02). Kept current by the
parity/QA session; each gap has one owner. `docs/desktop-port.md` is how a feature comes across; this is what is left.

**Owners** (one session each, started 2026-12-02):
`icons` · `voice` · `chat` (conversation + permissions) · `tasks` (tasks + browser use) · `knowledge` (knowledge +
memory) · `parity` (everything else, and QA).

**Marks:** ✅ in the app and checked · 🟡 in the app, part missing · ❌ not in the app · 🌐 browser-only by design
(`docs/desktop-port.md` §1), the app shows status or points to the browser.

Last checked: 2026-12-04 against `feat/restyle` 7c94ca4e.

## 1. Extension changes since the desktop port began (2026-11-25)

| PR | Change | In the app? | Owner |
|---|---|---|---|
| #253 | Follow-ups kept after a planner "done"; repair retries; WhatsApp read-back; right recipient | Browser agent only; Ava Brain's loop has its own WhatsApp tools | `tasks` (check Ava Brain loop keeps follow-ups too) |
| #257 | Extension uses the app's connectors through Ava Brain | ✅ both sides | — |
| #261 (#259) | WhatsApp reads indexed into the knowledge base | ❌ Ava Brain's own WhatsApp loop (D7b) does not index what it reads into Ava Brain's knowledge store | `knowledge` |
| #263 (#262) | Planner read-side self-check (a claimed read/find that never ran) | Extension planner only; Ava Brain's loop has no equivalent check | `tasks` |
| #265 (#264) | Enter in a contenteditable search box is not "send" | Browser agent only (applies when the app drives the browser) | `tasks` (verify through `use_browser`) |
| #266 | Changelog for the week | Docs | — |
| #268 (open, #267) | Vendor upstream's browser-control module (click/scroll/drag/recover) | Not wired yet | `tasks` |
| #241 | Pause, skip and stop what Ava says; the mic silences it | ✅ app V1–V3 (#273, #274, #276) | `voice` |
| #233–#238, #242–#258 | Desktop port itself | see §2 | — |

The extension's own unit tests pass on `feat/restyle` (see §4 for the run).

## 2. Every extension place and setting, against the app

### Places (the panel's left rail)

| Extension | App | Mark | Owner / note |
|---|---|---|---|
| Chat (threads, history, attachments, stop, follow-ups) | Chat | 🟡 | `chat`: attachments, chat list/history parity, permission prompts at Claude Code level |
| Home / Today (the day's numbers: steps, held, calls, cost, sites) | Today | ✅ | From Ava Brain: what he asked (app, WhatsApp), Ava's steps and tools, her tasks' runs, calls, what waits. Cost, browser steps by site and held clicks stay on the extension's Today 🌐 |
| Inbox (approvals, offers, rounds' check-ins, follow-up cards) | Inbox | 🟡 | `parity`: check-in offers and follow-up "mark done" offers shown and answerable; `chat`: approvals in place |
| Tasks (board, WhatsApp tasks, call tasks) | Tasks | 🟡 | `tasks` |
| People (who's who, follow-up status) | People | 🟡 | `tasks`: follow-up status per person |
| Knowledge base (search, save page, ask) | Knowledge | 🟡 | `knowledge`: save, notes, WhatsApp index (#261) |
| Meetings (notes, ask, call tasks) | Meetings (read/search) | ✅ / 🌐 capture | Settings in Settings › Meetings; capture stays 🌐 |
| Workflows | Workflows | ✅ | Drafting and approvals 🌐 |
| Agents | Agents | ✅ | — |
| Connectors | Connections › Connectors | ✅ | — |
| Models | Models | ✅ | — |
| Workspaces, Product, Numbers | Workspaces, Product, Numbers | ✅ | — |
| Skills | Skills | ✅ | Reviewing an installed skill 🌐 |
| Ava Keys | Keys | ✅ | — |
| Notifications (Chrome notices for approvals, meetings, briefs) | Mac notifications: Inbox approvals and high-priority items, Ava's tasks | ✅ | High priority only while Chrome is closed (Chrome shows it otherwise); meeting and brief notices stay in Chrome 🌐 |
| Onboarding (name, model) | Get Ava ready (first run opens on it: Ava Brain, microphone, calendar, model, Chrome, folders) + Settings › General › Names | ✅ | Ava's name is the mirrored General record, so it is set in the app once Chrome is paired (until then she is "Ava"); the wake word 🌐 |

### Settings pages

| Page › section | App | Mark | Owner |
|---|---|---|---|
| General › Names, How it writes, Spending, While it works, Browser agent limits | Settings › General | ✅ | — |
| General › Look | Settings › Look | ✅ | `icons` for icon set |
| General › Confirm before acting (gate), Site permissions | — | ❌ | `chat` |
| General › Highlights, Agent | partly in Browser agent limits | 🟡 | `tasks` |
| General › Check-ins (rounds) | Settings › Rounds and check-ins (on/off) | ✅ | What ran today and Run now 🌐 |
| General › Setup checklist | Get Ava ready | 🟡 | `parity` |
| Models | Models | ✅ | — |
| Voice › read aloud, voice identity | Settings › Voice | ✅ | — |
| Voice › presets, engines, health, wake, patience, ambient, audio devices, vocabulary | Voice input only | 🟡 | `voice` (wake/ambient 🌐) |
| Personalities | Settings › Personalities & agents | ✅ | — |
| Memory › About you | Settings › Memory | ✅ | — |
| Memory › Chat history, Memory index, Agents' memory, Your data, Backups | — | ❌ | `knowledge` |
| Connections › Connectors, Obsidian, Calendar, Ava Brain | Connections | ✅ | — |
| Connections › WhatsApp: link/unlink | Connections › WhatsApp | ✅ | — |
| Connections › WhatsApp: your phone (code to text Ava), your other number, test message, shared folders, guests and join codes, groups on/off | Connections › WhatsApp | ✅ | `parity` (this PR). Joining, leaving and members of a group stay in the browser |
| Connections › WhatsApp: what Ava messages you about, quiet hours, voice replies | Connections › WhatsApp › Notices | ✅ | Mirrored record; quiet hours also go to Ava Brain |
| Meetings › Meetings, Brief, Inbox, Recordings | Settings › Meetings | ✅ | Mirrored records; recording itself and the Inbox's tab watchers 🌐 |
| Privacy › Hosted tracing | Settings › Privacy & safety | ✅ | — |
| Privacy › Firewall (page rules) | — | 🌐 | status line only |
| Privacy › Installed skills review | Skills | 🟡 | 🌐 by design |
| Help › How do I…, Install | Help | ✅ | — |
| Help › Updates | Settings › Updates | ✅ | — |
| Help › Feedback | Help › Report a problem | ✅ | Opens GitHub's forms in his browser with the app's version filled in; nothing sent from the app |

### App-only (no extension equivalent needed)

Startup switch, watcher, Ava Brain hosting, Get Ava ready, signing and updates, voice in the window, the rail's
icons (`icons`).

## 3. Order of work for `parity`

1. ~~WhatsApp settings in the app (number, test, shared folders, guests, groups).~~ Done; quiet hours and what Ava messages him about come with the settings mirror in 2.
2. ~~Meetings settings, Check-ins and WhatsApp's notices and quiet hours in Settings (mirror the records).~~ Done; an older Ava Brain gets the other settings and these wait until Ava is updated.
3. ~~Mac notifications when Ava waits for his click.~~ Done.
4. ~~Today on the app's home.~~ Done.
5. ~~Help › Feedback; first-run walk-through.~~ Done (see Onboarding above for what the first run covers).

## 4. QA log

Daily end-to-end on the installed Ava.app: every page opens, chat answers, Back works, no console errors, pairing
with the extension, WhatsApp answering. Newest first.

- 2026-12-04: installed Ava.app from 7c94ca4e (#299 Mac notifications, #306 Today), signature verifies. Its pages
  against a scratch Ava Brain run from the app: all 20 rail pages open, no console errors, none says it failed.
  Not checked: a real Mac notification banner (needs the running app; Avi's is the Dec 2 build until he reopens it),
  chat answering, pairing with the real extension, WhatsApp answering.
- 2026-12-03: installed Ava.app from 55b84d19 (#289), signature verifies. Its pages against a scratch Ava Brain run
  from the app, paired as a stand-in extension: all 18 rail pages open, no console errors, none says it failed.
  Settings › Meetings, Rounds and WhatsApp notices show the synced values (brief 08:30, quiet from 22:00); turning
  rounds off in the window is saved in Ava Brain; live captions can only be turned on in Chrome (the toggle is
  disabled when off and Ava Brain refuses it, 400). Not checked: chat answering, Back, pairing with the real
  extension, WhatsApp answering (no linked WhatsApp in the scratch home).
- 2026-12-02: extension unit tests on `feat/restyle` e4f54964: 3879 passed, 0 failed. Ava Brain tests: all pass alone;
  `sessions.test.ts` needs `companion/spike/eve-probe` fixtures removed in 631aa92a (fails locally only).
  App window (built renderer against a scratch Ava Brain): Connections opens with no console errors; adding a shared
  folder asks, then lists it. Installed-app pass: after this PR merges.

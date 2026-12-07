# Desktop chat and permissions: gap list

Avi, 2026-12-02: "make the desktop app conversation, permission, and things like that… 100% functional, at least up
to the level of what we have at Claude Code." This file compares the Ava app (`desktop/`, answered by Ava Brain's own
loop in `companion/src/assistant`) with Claude Code (CLI and desktop) and the extension's side panel, and says which PR
closes each gap. ✅ done, 🟡 partly, ❌ missing.

## How the app's chat works today (before this work)

- One chat per window, kept in `localStorage` (`ava-desktop-chat`, the last 300 lines). "New chat" starts another id
  and the old one is gone from view; Ava Brain still has its messages in `ava.db`.
- The window sends words to `/desktop/send`; Ava Brain answers with `generateText` (no streaming) and puts the whole
  answer in an in-memory reply list the window polls every second or two. Only "working", "answer", "ask", "error"
  and "needs click" come back: tool calls are invisible.
- A send (WhatsApp to others, a connector tool set to Ask) asks with a 4-digit code: he must type `YES 1234`.
- The model is one for all chats (Settings › Model; the in-chat fix from #258).

## Conversations

| Feature | Claude Code | Extension panel | App before | Closed by |
|---|---|---|---|---|
| Streaming answer, word by word | ✅ | ✅ | ❌ whole answer at the end | PR 1 |
| Tool calls shown inline, collapsible, with inputs and result | ✅ | ✅ (steps) | ❌ | PR 1 |
| Stop a turn | ✅ Esc | ✅ | ❌ | PR 1 |
| Edit a sent message and resend | ✅ (rewind) | ❌ | ❌ | PR 1 |
| Retry a failed turn / regenerate an answer | ✅ | 🟡 retry | 🟡 resend after model fix | PR 1 |
| Copy a message / a code block | ✅ | ✅ | ❌ | PR 1 |
| Markdown and code rendering | ✅ | ✅ (streamdown) | ❌ plain text | PR 1 (own small renderer, no new dependency, no raw HTML) |
| Attachments: files, images, paste | ✅ | ✅ | ❌ | PR 1 (text files and images; images go to models that take them) |
| Conversation list, search, rename, delete, pin | ✅ (resume, /rename) | ✅ (history) | ❌ one chat | PR 1 (kept in Ava Brain's `ava.db`, not the window) |
| New chat shortcut | ✅ | ✅ | 🟡 button | PR 1 (⌘N) |
| Keyboard shortcuts (send, newline, stop, search, edit last) | ✅ | 🟡 | 🟡 Enter only | PR 1 (⌘N, ⌘K, Esc, ↑, ⌘/ list) |
| Long chats: compact when the context fills | ✅ auto-compact, /compact | ❌ | ❌ last 30 messages only, older ones silently dropped | PR 1 (older turns summarised into one note, shown in the chat; "Compact now" button) |
| Model per chat | ✅ /model | 🟡 | ❌ one model | PR 1 (a chat may pin a model from the Models list; default follows Settings) |
| Errors explained inline, with the fix | ✅ | ✅ | ✅ #258 (kept) | — |

## Permissions

| Feature | Claude Code | Extension panel | App before | Closed by |
|---|---|---|---|---|
| Per-tool Ask first / Always allow / Off | ✅ allow/deny rules | ✅ connectors | 🟡 connectors only (#256) | PR 2 (Ava's own tools too) |
| Permission modes | ✅ default, accept edits, plan, bypass | 🟡 auto mode | ❌ | PR 2: **Ask** (default), **Auto-accept changes** (her own notes and tasks go through; sends still ask), **Read-only** (only tools that look run: nothing changes, sends, or goes to the browser). No bypass mode for sends: they always ask. |
| Approval card with exact inputs; Allow once / Always / Deny | ✅ | ✅ ConfirmCard | ❌ typed `YES 1234` | PR 2 (cards in the window; the code stays for WhatsApp, where there are no buttons) |
| Remembered permissions page: review, revoke | ✅ /permissions | 🟡 | ❌ | PR 2 (Settings › Permissions) |
| macOS permission status with one-click fixes | n/a | n/a | 🟡 mic in Get Ava ready | PR 2 (mic and calendar with Allow / Open System Settings; accessibility and screen recording shown as "not used yet", since Ava uses neither) |
| Audit log of what ran and who allowed it | 🟡 transcripts | ✅ activity | ❌ | PR 2 (Settings › Permissions › What Ava did; inputs shortened, a send logs only who it went to, never its words or a number) |

## After PR 2

| Gap | Closed by |
|---|---|
| A chat the browser answers was not kept in the list | PR 3 (#301): his message and the browser's answer are kept in `ava.db` |
| Branching a chat (Claude Code's fork) | PR 4: **Branch** on an answer opens a new chat with everything up to it (words, tool steps, attachments, taint, its model); the first chat stays as it was |
| After outside content, a card asked him to allow a step the tool then refused anyway; while a card waited, the live line still said "working" | PR 5: no card for a step that will be refused (logged as not done); the live line says "Waiting for your OK below" |

## Rules kept

- Anything that sends to another person always asks, in every mode, every time. "Always allow" is never offered for
  it (as before: widening who she may message is his click in the window, not a model's).
- Text from pages, files and tools is data. A turn that read outside content cannot widen a permission.
- Keys stay in the Keychain. The audit log keeps tool names, a short summary of inputs and the outcome, never secrets.
- The extension is not changed by this work.

## Not in scope (said plainly)

- A chat answered by the browser (only when Ava Brain has no model of its own) takes no attachments: the browser
  cannot read his files. Since PR 3 it is kept in the chats list like the others; the browser's answers are kept as
  outside content, so a later turn that reads them follows the same rules as reading a page.

- Claude Code's file-edit diffs and shell tools: Ava has no file-writing or shell tool, so "accept edits" means her own
  notes, tasks and memory.

## Type ahead while Ava works (#271)

Claude Code lets you keep typing while it works; the app now does too. A message sent while Ava is answering waits
above the box ("Sends when Ava is done"), where it can be changed (pencil, or ↑ in an empty box) or removed. When her
answer ends, everything waiting goes as one message. **Send now** stops her and sends it at once; **Stop** alone puts
the waiting words back in the box, so nothing goes without him seeing it. Voice typing (Talk) queues the same way.
The queue lives in the window, per chat; it is not kept if the window is closed.

## Auto mode in the window (#211)

The extension's Auto mode (#188), per chat in the app. **Auto** above the chat turns it on for that chat only; a chip
over the box says it is on, what still asks, and has **Turn off**. While on, a step of Ava's own (a look-up, a note, a task) that he set to
Ask first goes ahead, is marked "went ahead (Auto)" on its step in the chat, and is logged in Settings › Permissions › What
Ava did as "Done without asking: Auto was on".

Still asks, Auto or not: a WhatsApp send (its own code); handing work to the browser or a service; a connected service's tool set to Ask first (a tool's name
cannot tell whether it sends, shares, pays or deletes, so it is never guessed); and every step in a turn that read
outside content (a page, a file, a service's answer). Read-only mode, tools turned off and the outside-content refusals
are unchanged: Auto only removes asks, never a refusal. The switch is written only by the window's `chats/auto` route;
a branch starts with it off; runs nobody watches (agents, routines, WhatsApp) never use it.

## Live retry countdowns (#212)

The extension's #189, in the app. When the model's provider is busy (5xx), asks Ava to slow down (429) or cannot be
reached, Ava Brain waits and tries again itself (`companion/src/assistant/retry.ts`; the AI SDK's own silent retries are
off for window chats) and the live turn says so, counting down: "The model's provider is busy. Trying again in 4s
(try 2 of 3)." A provider's retry-after is followed (at most 60 s); three tries in all; a wait never runs past the
turn's time limit, and Stop ends it. A try is repeated only when nothing was said or done in it yet, so a step never
runs twice. Wrong keys, refused requests and missing models are not retried: their plain error shows as before.

## Chats per window and site (#213)

The panel's per-tab chats (#195), in the app's terms. **Per window:** each chat in the list has **New window**, which
opens that chat in a window of its own (one window per chat; asking again brings it to the front). A chat window keeps
its own copy (`ava-desktop-chat:<id>`) and only ever shows that chat: another chat opens in its own window, and the
main window brings a chat's window to the front instead of showing it too (two windows would read each answer aloud
twice). Deleting a chat closes its window. **Per site:** under each chat's name
the list says which sites it is about ("on example.com"), read from the addresses in his messages and in Ava's tool
steps (pages she read, browser tasks), newest first, at most three (`companion/src/chats/sites.ts`). Searching a
site's name finds its chats. Hover actions (#190) stay in the extension's navigator.

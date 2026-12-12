# Knowledge and memory in the Ava app

What the app needs so that knowledge and memory work there as well as in the extension, and better. Owner: the
"knowledge + memory" stream of the desktop build (December 2026).

## Where things stand

- **Memory** has two homes today. The extension keeps the good one: the `about-you` record
  (`src/storage/lib/identity/memory.ts`): facts with a category (name, role, company, person, preference, goal,
  other), a workspace (or none = everywhere), `active` or `proposed` (waits for his OK), the words it replaced, plus
  goals and insights from reflection. It already syncs to Ava Brain as a settings record, and the app's
  Settings › Memory › About you edits it. Ava Brain has a second, separate list: the notes its chat keeps with
  `remember` (`assistant/store.ts`). The app's chat never sees his facts, and the extension never sees Brain's notes.
- **Knowledge**: the extension owns the knowledge base (Dexie, chunks, embeddings, WhatsApp reads since #261) and
  copies it to Ava Brain on its tick. The app's Knowledge page (#245) can search and read that copy, nothing more:
  no adding, no files, no folders, no delete.

## What the best ones do, and what we take

| Idea | Seen in | Take it? |
|---|---|---|
| Memory is a list of short facts he can read, edit and delete one by one | ChatGPT memory, Claude memory | Yes: already the `about-you` model |
| "Remember this" / "forget this" in plain words in the chat | ChatGPT, Claude | Yes, in both chats, on the same facts |
| Ava proposes, he confirms (nothing sensitive kept silently) | Claude's "memory from chats" with review, mem0's add/update/delete decisions | Yes: what Ava guesses is `proposed` until he keeps it |
| Update rather than duplicate; keep what a fact said before | mem0 (ADD/UPDATE/DELETE/NOOP), Zep's time-stamped facts | Yes: same words refresh, a changed fact keeps `previous` |
| Memory scoped to a project | Claude Projects, ChatGPT project memory | Yes: a fact's workspace (none = everywhere) |
| Core memory always in the prompt, the rest searched | Letta (core vs archival) | Yes: active facts in the prompt (capped), knowledge searched with sources |
| Answers say where they came from | Claude projects, NotebookLM | Yes: search results carry title and link, the prompt asks for them |

Not taken: a graph store (Zep), embeddings in Ava Brain for now (word search is enough at this size; the extension
keeps its embeddings).

## The design

**One memory, two windows.** The `about-you` record is the memory. Ava Brain reads and writes it through its settings
store; the existing sync carries every change to the extension and back. Brain's own notes stay only as a fallback for
a Brain that was never paired: once the record arrives, they are folded into it as facts (a note kept while reading
pages or messages comes in as `proposed`). The extension needs no change for this and stays self-sufficient.

**In the app's chat.** His active facts (and goals) go into Brain's system prompt the way the extension does it
(`identity/prompt.ts`): capped, fenced, never above the safety rules. `remember` adds a fact (active when he said it,
proposed when the turn read pages or messages), `forget` removes one, `recall` searches them.

**Ava learns on her own, with his control.** After a chat in the app goes quiet, a short model call proposes at most a
few durable facts from what he said. They wait as `proposed`; nothing is used until he keeps it.

**A Memory page in the app** (its own place in the rail, not a tab inside Knowledge): waiting for your OK on top,
then people, you, preferences, goals and ongoing work; search, add, edit the words, move to a workspace or everywhere,
delete. The Memory page is the only place in the app that edits it: it also shows the current goals and "Lately" (#348).

**Knowledge the app can add to.** Ava Brain gets its own knowledge sources: files, folders and web links he adds in
the app, and the folder `~/Documents/Ava`, watched. Brain reads them (text, Markdown, PDF, HTML, Word), keeps them as
its own knowledge items beside the extension's copy, and shows each source's state (reading, kept, failed and why).
He can remove or re-read one. The chat's `search_knowledge` finds both and gives the title and link to cite.
The extension takes Brain's items into its own knowledge base on its tick (as it does Obsidian and Drive documents), so
the browser can answer from them too, and keeps them when Brain is gone.

## Pieces (one PR each)

1. **Shared memory** — Brain's chat reads and writes the `about-you` facts; notes folded in; a Memory page in the app.
2. **Knowledge sources** — files, folders, links and the watched folder in Ava Brain; Add, state, remove and re-read
   in the app's Knowledge page; citations from `search_knowledge`.
3. **Both ways** — the extension takes Brain's knowledge items; Ava proposes facts from app chats.
   Built: Brain lists its files and links as whole documents (`/v1/data/own-knowledge`); the extension keeps each as a
   document with sourceId `brain:<key>` (`desktop-remote/brain-knowledge-sync.ts`), never sends those back, and drops one
   Brain no longer lists. `memory/learn.ts` reads only his words in a chat quiet for 10 minutes and proposes at most 3
   facts; "Learn from my chats" in the Memory page turns it off.

## Not in scope here

Brain-side embeddings, sharing memory between people, the extension's own Memory settings page (unchanged).

## Status (4 December 2026)

All three pieces are merged (#286, #288, #293, #302) and checked in the installed app against a scratch Ava Brain:

- Memory page: add, keep or "Not right", the "Learn from my chats" switch.
- Knowledge › Files and links: Documents › Ava read on its own, a folder added from the page, found by search with its
  path, removed again.
- Live sync with a paired test extension (Chrome for Testing): a file added in the app reached the extension's
  knowledge base; after his import Ava Brain held only its own copy (nothing echoed); removing the folder in the app
  removed it from the extension.
- Learning: with a stand-in model, a quiet app chat gave two proposed facts about 14 minutes later, waiting for his OK.

Still open: a total size budget or a full-text index for Brain's knowledge search (it loads every item per query), the
list counts past 10,000 items, and learning only from the 200 chats the list returns.

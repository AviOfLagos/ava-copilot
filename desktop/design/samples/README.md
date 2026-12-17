# Ava desktop: three UI directions

Static, clickable prototypes for choosing a direction before the desktop app is rebuilt. Sample data only, no real
names, nothing is wired to Ava Brain. They do not restyle the current screens: each starts from the feature list
(`docs/desktop-parity.md`) and one structure: **workspaces at the top, and chats, tasks, people, meetings, knowledge
and memory inside each one**, plus **General** for anything not placed or not confirmed yet.

Start at `index.html` (the comparison page), or open `a/index.html`, `b/index.html` or `c/index.html` in a browser and click around. Screens by link:
`#home`, `#workspace`, `#people`, `#approval`, `#settings`, `#general` (A also has `#switch`; B and C have `#chat`).
Screenshots at 1440×900 are in `shots/`.

Shared rules in all three: amber means only "waits for your click"; every send asks, with no "always"; Ava's guesses
about where something belongs wait in General until confirmed; settings have a side index.

## A · Paper — one workspace at a time

1. Optimises for calm and focus: the closest to Claude Desktop, a warm, quiet sidebar and a centred conversation.
2. Nesting: a workspace switcher sits at the top of the sidebar; under it, that workspace's sections and its recent chats.
3. Today, Inbox and General sit under "Everywhere", so cross-workspace things are always one click away.
4. Details (a person, a task) open in a pane beside the chat, so the conversation never leaves the screen.
5. Trade-off: moving between workspaces is two clicks, and you see only one workspace's chats at a time.

## B · Graphite rail — every workspace on screen

**Chosen (2026-12-15), with two changes now in the sample:** "Waiting for you" sits on a Home screen above the
question box, as in C (the rail's Home button carries the badge, no separate Inbox); and the left nav collapses
to a slim icon column (rail stays) with the sidebar button, ⌘\ or ⌘B, remembered across reloads. Screens: `#home`,
`#chat`, `#workspace`, `#people`, `#approval`, `#settings`; add `?nav=slim` to open it collapsed.


1. Optimises for speed for a heavy user: a rail of workspaces (like a team chat app), a tree of the open one, ⌘K and ⌘N.
2. Nesting is literal: the tree shows Chats, Tasks, People, Meetings, Knowledge and Memory, each expandable in place.
3. General is the tray at the top of the rail, with a count of what waits to be placed.
4. A context pane shows what Ava used for the answer (sources, people, tasks); approvals read like a coding agent's prompt.
5. Trade-off: dense and dark, more to learn on day one; three columns leave the chat narrower on a laptop.

## C · Desk — start from the question

1. Optimises for "just ask": the home is one big question box with today's waiting items, schedule and running work.
2. The sidebar is only chats, grouped by workspace; a workspace's own page has tabs for its sections.
3. Any section opens as a split beside the chat you are in ("Open beside"), so you check People without leaving.
4. General is a group in the sidebar and a "To place" tab with one-click "Yes, Harbor Café" answers.
5. Trade-off: sections are one level deeper (open the workspace, then a tab), and the light, roomy look shows less at once.

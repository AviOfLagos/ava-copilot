# The Ava app's look: Graphite studio

Avi, 2026-12-07: the app "still looks very primitive and just there". He wants something "unique and beyond what we
currently have", "friendly and easy for anybody who's not even tech savvy to understand", and the message actions
(read aloud, branch, copy, ask again) outside each message's box. This is the direction for `desktop/`. The extension's
Graphite glass (`docs/DIRECTION.md`) is the mood board: Avi likes it, and the app should feel like the same product,
grown up for a full window.

## Looked at

| App | Worth taking | Not here |
|---|---|---|
| Claude desktop | Answers set as text, not boxed; actions in a quiet row under the answer | Its beige; a sidebar that is only a chat list |
| ChatGPT desktop | Starter suggestions on an empty chat; a round send button | Model jargon in the header |
| Raycast | Keyboard hints beside actions (`⌘N`); frosted sidebar | Command-palette-first: too much for a non-technical user |
| Arc | A living, coloured presence in the chrome | Hidden gestures nobody finds |
| Linear | Grouped sidebar with small uppercase labels; one accent | Density for power users |

Rejected pole: the "AI dashboard" look (neon glow, gradients everywhere, 3D). Colour keeps a job, as in the extension.

## Decisions

- **Ground:** the extension's graphite `#0C0E13` (light: frosted paper `#F3F4F7`) with two soft lights, mint at the top
  left and periwinkle at the right. Surfaces are three layers: sunk (the sidebar), raised (cards), floating (the
  message box, menus).
- **Type:** Geist for words, Geist Mono for labels, keys and numbers. Bundled (`desktop/src/renderer/fonts`, OFL),
  because the app makes no third-party calls. Page titles at -0.02em.
- **Colour has jobs:** mint is "Ava is acting" and the one main action on a screen; amber is only "waits for your
  click"; periwinkle is calls and meetings. Nothing else is coloured.
- **Sidebar in plain groups:** Your day (Chat, Today, Inbox, Tasks), What Ava knows (People, Twin, Knowledge, Memory,
  Workspaces, Meetings, Product, Numbers), Set up Ava (Workflows, Skills, Models, Connections, Keys, Agents). Help and
  Settings stay at the foot, in sight however short the window. A group is decided by a place's `order`
  (`rail.tsx`), so a new feature lands in the right group by itself.
- **Signature move, Ava's orb:** a small living orb (mint into periwinkle) that breathes; it is Ava's face in the
  sidebar, beside each answer, and large on an empty chat. Still when motion is reduced.
- **Chat:** his words in a soft mint bubble on the right; Ava's answer unboxed, as text, with the orb beside it. The
  actions (Copy, Read aloud, Ask again, Branch, Edit) sit in a row of round icon buttons **under** the message,
  outside its box. They show on hover, are always there on the latest answer, and are always reachable by Tab; each
  has its name as a tooltip and to a screen reader.
- **Message box:** a floating dock with the paperclip, Talk and Hands-free on the left of Send, and a round mint Send.
- **Words:** every label is a plain verb. An empty page says what will appear and how to make it appear. An error
  says what happened and what to do next.
- **Motion:** 140–220 ms ease-out; the orb breathes at 4 s. `prefers-reduced-motion` stops all of it.
- **Access:** keyboard focus is a visible mint ring on everything; light, dark and system themes; macOS "Increase
  contrast" strengthens lines and grey text.

Tokens: `desktop/src/renderer/tokens.css` (on top of `src/ui/lib/theme.css`, which the extension shares). Components
use token names only.

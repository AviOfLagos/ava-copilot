# Twin

A digital twin inside Ava. It learns how the user writes to each kind of person, knows the same person across
every app, and predicts the reply they would likely send and the thing they would likely do next.

Avi, 2026-12-03: "build this in a way that we can always improve it… knowledge parts, a way for you to always learn
how I would do stuff, how I would reply people, what I would probably say, some sort of predictive algorithm behind
the scenes… from scratch up and connecting it to Ava." It becomes its own product later.

## The short version

- **One package, one door.** Everything is in `twin/` (no runtime dependencies, Node's built-in SQLite). Ava Brain,
  the app and the extension only call `openTwin(...)` and the object it returns. Nothing reaches into its tables.
- **Four parts:** Import (readers for each app's own export, and live reads), People (one person, many handles),
  Your voice (a style card per relationship, plus the user's own past replies as examples), Predict (the likely reply
  and the likely next action).
- **Built to improve.** Style models are versioned and can be rolled back. Every draft, correction and quiz answer is
  kept as a feedback event. An eval harness scores every part on a synthetic corpus and fails the build when a number
  drops. Importers, predictors, language markers and the text generator are plug-ins.
- **Private by construction.** Local by default. Only the user's own messages teach the style; other people's words
  are context for one reply and are never profiled. Drafts before sends. A "never twin" list. Delete one source or
  everything.

## Read next

| File | What it holds |
|---|---|
| [architecture.md](architecture.md) | The parts, how a draft is made, where it plugs into Ava, what is pluggable |
| [data-model.md](data-model.md) | The tables in `twin.db`, and how versions and feedback are kept |
| [api.md](api.md) | The package's API and the Ava Brain routes that mirror it |
| [evaluation.md](evaluation.md) | The metrics, the synthetic corpus, the blind quiz, how to rerun |
| [research.md](research.md) | What was taken from mem0, Letta, Zep, stylometry, Smart Reply and recommenders, and what was not |
| [phases.md](phases.md) | The phases, what each PR carries, and what is deliberately left for later |

## Rules that do not change

1. **Local by default.** Exports are read and kept on the Mac in `twin.db`. A cloud model sees a draft's context only
   when the user turned that on, per source, after reading a plain list of what leaves the Mac.
   *What a model may see.* The host says whether its model runs on the Mac. Ava Brain takes an address on this Mac
   (`localhost`) for a local model, unless the model's name says cloud (Ollama serves its `…-cloud` models from the
   local address). A local proxy that forwards to a cloud model under another name cannot be told apart: whoever
   sets one up has chosen where their prompts go.
2. **Only the user's messages teach the style.** Other people's messages are stored as context (what was being
   answered) and for linking a handle they stated themselves. They never enter a style card, never become an example
   of how to write, and no profile of them is built.
3. **Drafts before sends.** The twin returns words. Sending stays behind Ava's gate (`reviewAction` in the extension,
   approvals in Ava Brain). Autopilot is per contact, off by default, and not built in phase 1.
4. **Never on autopilot:** money, legal or medical replies. The twin marks such a message (`sensitive`) and a host may
   only draft for it.
5. **Never twin.** A person on that list gets no card, no examples and no draft, and their chats are skipped by
   learning.
6. **Delete.** One source (its messages, handles and what was learned from them) or everything.
7. **Platform terms.** The twin never talks to a platform. Ava acts in the user's own browser, at human pace, with
   approval.
8. **Synthetic fixtures only.** This is a public repository: no real message, name, number or handle in a test, an
   eval or a doc.

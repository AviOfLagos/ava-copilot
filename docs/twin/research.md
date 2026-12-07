# Twin: what we took from others

Written from what these systems and papers are known for; check a source again before leaning harder on a detail.

## Memory systems

| System | Its idea | Taken | Not taken |
|---|---|---|---|
| **mem0** | An extraction step turns talk into short facts; each new fact is ADD, UPDATE, DELETE or NOOP against what is stored | Feedback is applied the same way: a correction updates the pair it corrects instead of piling up beside it; a rule replaces a contradicting rule | A model deciding what to store. The twin stores messages as they are and derives from them with plain code |
| **Letta (MemGPT)** | A small core memory always in the prompt; a large archive searched when needed | The style card is the core (always in a draft's prompt, capped); past replies are the archive (searched per draft) | Letting the model edit its own memory |
| **Zep / Graphiti** | A graph of people and facts where every edge has a time it was true | Handles and links carry when and how they were learned; a link can be undone without losing history; reply timing is per person and per app | A graph database. Three tables do it at this size |

Facts about the user ("works at…", "prefers…") stay in Ava's `about-you` memory, which already follows the mem0 and
Claude/ChatGPT pattern (docs/desktop-knowledge-memory.md). The twin does not keep a second copy.

## Writing style (stylometry)

- **Function words and character n-grams** identify an author better than topic words, and survive a change of
  subject. Burrows's Delta compares authors by z-scored function-word frequencies. → The style distance, and the
  part of the card that is not hand-named features.
- **Authorship verification** ("were these two texts written by the same person?") is the honest test of imitation.
  → `reply.told_apart` in the evals, and the blind quiz with the user as the verifier.
- **Short texts are hard**: one chat message carries little signal. → Features are measured over all of the user's
  messages to a person or group, and a contact with little data borrows from their group (shrinkage).
- **People write differently to different people** (audience design, accommodation). → Cards per relationship, not
  one card.
- **Code-switching** between English, Pidgin and Yoruba, Igbo or Hausa is part of the style, and general language
  detectors do badly on it in short messages. → Small, readable marker lists per language, as a plug-in.

## Suggested replies and personalisation

- **Smart Reply** (Kannan et al., 2016; Henderson et al., 2017): choose a reply from ones people really wrote,
  instead of generating; keep suggestions diverse; a separate decision on whether to suggest at all. → The
  `retrieval` predictor draws from the user's own past replies, drops near-duplicates, and returns nothing when no
  past moment is similar.
- **Smart Compose** (Chen et al., 2019): a global model blended with a small per-user model. → The same blend at the
  card level (person, group, everyone), and later a local fine-tune as one more generator.
- **LaMP** (Salemi et al., 2023): for personalising a language model, retrieving a few of the user's own items into
  the prompt gets most of the gain, before any training. → Levels 1 and 2 first (examples and card); fine-tuning is
  phase 4 and optional.
- **On-device learning** (Apple's keyboard, Gboard): the personal part never leaves the device. → Local by default;
  a cloud model is an opt-in per source.

## People across apps

- **Record linkage** (Fellegi and Sunter, 1969): each agreeing field adds evidence by its weight; two thresholds
  split pairs into link, ask a person, and no link; compare only within blocks to stay fast. → The linker: weights
  per signal, link at once above the top threshold, one question in the middle band, blocking on name tokens and
  identifiers.
- **Remembered non-matches** matter as much as matches: a rejected pair must never come back. → The `apart` table.

## Next action

- **Sequence recommenders** (Markov chains, then GRU4Rec and SASRec) predict the next item from the recent ones. →
  Phase 1 uses the simplest form that works with little data: per-person statistics (who is waiting on whom, the
  user's usual time to answer, promises made). The interface is a `Predictor`, so a learned model replaces it once
  feedback has accumulated.
- **Contextual bandits** learn from which suggestion was taken. → Every suggestion and what happened to it is
  already stored (`drafts`, `feedback`), which is the log such a learner needs.

## Deliberately not done

- No embeddings in phase 1. Word and character-trigram similarity is strong for short, code-switched chat, costs
  nothing and needs no model download. `Similarity` is a plug-in; an embedder is a later option.
- No profile of anyone but the user, however useful it might be for prediction.
- No scraping, and no platform API. Only the user's own exports and what Ava reads in the user's own browser.

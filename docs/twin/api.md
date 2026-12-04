# Twin: API

## The package

```ts
import { openTwin } from '@twin';

const twin = openTwin({
  file: '/…/twin.db',            // or ':memory:'
  now: () => Date.now(),
  generator: () => model,        // optional: the host's model, { local: boolean, write(prompt, signal) => Promise<string> }, or null
  similarity,                    // optional: replaces words-and-trigrams likeness (an embedder)
  lexicons,                      // optional: more languages for the card to notice
});
```

Everything a host does goes through this object. The groups below are the whole surface.

### `twin.status()`

`{ enabled, sources, messages, mine, people, questions, pairs, model: { version, builtAt, messages } | null, quiz: { asked, fooled } }`

### `twin.settings`

`get()`, `set(patch)`: `enabled`, `myNames`, `dialCode` (for numbers written without a country code), `autoImport`,
`cloudDrafts`, `hostPeople` (on by default: the host's people may be given as a source; off, `addPeople` takes
nothing).

### `twin.sources` (import)

| Call | Does |
|---|---|
| `detect(path)` | Which importer would take this file, folder or zip, and how sure it is |
| `add(path, { kind? })` | Reads a file, a zip or a folder (a folder may hold several exports). Returns `{ imported: [{ source, conversations, messages, mine, handles, people, skipped }], failed, linked, questions, version }`. Reading the same export again adds nothing. Fails with `needs_name` when it cannot tell which side of a chat is the user |
| `observe({ platform?, chat, group?, messages })` | Live messages, e.g. from Ava's WhatsApp Web read. Each message: `{ mine, text, at?, sender? }`. Only when the twin is on. The chat is known by the name the page shows: where an export knows it by another key (Instagram), the live chat is a person of its own and the user is asked once whether the two are one |
| `kinds()`, `register(importer)` | The importers there are; adding one |
| `addPeople(source, people)` | People a host already knows (Ava's People), each with names and contacts |
| `list()`, `remove(id)`, `setCloud(id, allowed)` | The sources, deleting one, allowing a cloud model for one |

### `twin.people`

| Call | Does |
|---|---|
| `list({ query?, limit? })`, `get(id)` | People with their handles, group, message counts |
| `questions()` | Open "are these the same person?" pairs, strongest first |
| `answer(linkId, 'same' \| 'different')` | Merges, or remembers that they are apart |
| `merge(a, b)` | Joins two people on the user's word |
| `unlink(handleId)` | Takes a handle off a person (it becomes its own person) and remembers it |
| `setGroup(id, group)`, `setNever(id, never)`, `rename(id, name)` | The user's own settings on a person |
| `resolve(text, { platform? })` | "Tunde" → the person and their handle on that platform (or the candidates, to ask) |

### `twin.voice`

| Call | Does |
|---|---|
| `rebuild({ note? })` | Builds a new style-model version from what is stored and makes it active (imports and merges keep the cards up to date by themselves) |
| `card(scope)` | The card for `all`, `group:<g>` or `person:<id>`: the measured features and the plain sentences |
| `rules(scope)`, `addRule(scope, text)`, `removeRule(id)` | The user's own rules |
| `versions()`, `activate(version)` | Style-model versions; going back to one |

### `twin.predict`

| Call | Does |
|---|---|
| `reply({ person? , chat?, platform?, incoming, context?, ask? })` | A draft: `{ id, personId, candidates: [{ text, predictor, score }], examples, sensitive, generator: 'none' \| 'local' \| 'cloud', version, reason? }`. `ask` is what the user wants said, when they gave it ("tell her I'll be late"). `reason` says why there is nothing: `never_twin`, `nothing_learned`, `nothing_similar` |
| `guidance({ person?, chat?, platform?, incoming?, cloud? })` | For a host with its own model: `{ personId, text, examples, version, sensitive }`, a block to put in its prompt. `cloud` (the default) says the host's model is not on this computer: the description of the style is given, the user's past messages only where they allowed it |
| `register(predictor)` | Adds a predictor |
| `next({ person })` | Likely next actions: `[{ kind: 'reply' \| 'follow_up' \| 'move_app', why, score }]` |
| `waiting({ limit? })` | Who is waiting on the user, across everyone, people owed an answer first, then promises of the user's own: `[{ person: { id, name, group }, action, incoming, at, readAt }]`. `action` is that person's best next step; `incoming` is what they said last, for a draft to answer (empty for a follow-up); `readAt` is when the twin last read the chat, which is as fresh as the line can be. A sign-off ("ok thanks"), a chat quiet for a month, a message with no time on it, a group and a never-twin person are never in it (architecture.md, "Who is waiting") |
| `leaves({ person })` | What a cloud draft for this person would send, as a plain list (nothing is sent by asking) |

### `twin.learn`

| Call | Does |
|---|---|
| `feedback(draftId, { kind, final?, note? })` | `used`, `edited` (with the final words), `rejected`, `not_me` (with the words the user would use) |
| `record({ person?, chat?, platform?, incoming, offered }, feedback)` | The same for a draft the host's own model wrote |
| `stats()` | Acceptance, edit distance and corrections, per style-model version |

### `twin.quiz`

| Call | Does |
|---|---|
| `next()` | A round: `{ id, incoming, first, second }`, the user's real reply and the twin's draft in a random order, or `null` when there is nothing fair to ask |
| `answer(id, 'first' \| 'second')` | `{ correct, real, draft }` |
| `skip(id)` | The user would rather not judge this round: it is not counted and that reply is not asked about again |
| `stats()` | `{ asked, fooled, exact, rate, low, high, byVersion }` (the interval is Wilson's, 95%; `exact` counts drafts that came out word for word the real reply, which are not asked) |

### `twin.forget`

`source(id)`, `person(id)`, `everything()`.

Forgetting removes the words, not only the rows that pointed at them: the messages (a person's lines in group chats
too), the reply index, drafts, corrections and what was learned from them, quiz rounds not yet answered (answered
ones keep their count and lose their text), the person's own rules and cards, a source that held only that person,
and the words of every draft made for no one in particular (nothing says whose they hold; how those drafts fared
is still counted). What was learned for other
people stays. The database runs with
`secure_delete` on and its log is cut back after each of these, so the bytes are gone from `twin.db` and
`twin.db-wal`, not merely unlinked. `safety.test.ts` reads the file to check.

`learn.record` for a person marked "never twin" keeps nothing and answers `{ draftId: null, learned: false }`.

`learn.offered({ chat, platform, incoming, offered })` keeps a draft the host's own model wrote and put before the
user, when what they do with it is not known yet. It answers `{ draftId }`, or `{ draftId: null }` when there is no
one person behind the chat, no message it answers, or the person is on the never-twin list. Offered again while
still open, it is the same draft and waits from then. `sources.observe` then answers
`{ added, personId, seen: { used, edited, own } }`: the open drafts of that person this read settled; an import
settles them the same way from what it read. A read settles a draft only when it shows both the message and the
reply (architecture.md, "Learning from use"), so a host hands over the end of the chat as the page has it, not only
what is new, and sets `gap: true` on a message that follows something it could not hand over. `learn.stats()`
counts, per style version, how many answers were `seen` rather than pressed. Over HTTP the extension sends
`kind: 'offered'` to `/v1/twin/feedback`.

## Ava Brain's routes

`companion/src/twin/routes.ts` mirrors the calls above, one POST route each, checked with zod schemas in
`src/shared/lib/protocol/twin.ts`.

- **The window** (`auth: 'desktop'`): `/desktop/v1/twin/<group>/<call>`, for example `/desktop/v1/twin/overview`,
  `/desktop/v1/twin/sources/add`, `/desktop/v1/twin/people/answer`, `/desktop/v1/twin/quiz/next`.
- **The paired extension** (`auth: 'api'`): `/v1/twin/status`, `/v1/twin/observe`, `/v1/twin/guidance`,
  `/v1/twin/feedback`. Nothing else: the extension cannot import, delete or read people. It asks `status` before
  each time something read would leave it (the answer is `on`, nothing else). "On" is never remembered, so the
  next read after the twin is turned off stays in the extension; "off", or Ava Brain away, is remembered for half
  a minute. A switch flipped in the instant between that answer and the hand-over is caught by Ava Brain, which
  keeps nothing while the twin is off.

### What the extension hands over (`src/background/twin/whatsapp.ts`)

- Only messages the page names a sender for, on both sides: typed text and captions. A photo, a voice note, a
  sticker or a deleted message has no sender there, and is never taught as something the user wrote.
- A chat is one person when every message of theirs carries the chat's own name; anything else is a group, which
  is kept as a group and gets no one person's style.
- Times are settled once for a read (day and month order by a day above 12, "never from the future", or the
  messages being in order). When that cannot be settled, no message of the read is given a time.
- A reply the user approved is recorded as `used`, with the message it answered, only when the box held the draft
  as typed and this chat's box was then seen empty. There is no `edited` from here: the gate refuses to send a box
  the user changed. Nothing is recorded unless the chat was read in the last half hour and that read ended on the
  other person's typed words (not on the user's own message, a voice note or a photo), nor for a group, nor for a
  second reply to the same message.
- The draft is told to the twin as `offered` the moment it is in the chat box, before the user's click. If they send
  it as it is through Ava, `used` follows and answers that same draft. If they change it in the box, or clear it
  and write their own, the next read of the chat shows what they sent and the twin learns that.
- A sender's emoji are set aside when comparing names only if the chat's own name has none. When in doubt the chat
  is a group. A live group is kept under a key of its own, so a group named like a contact never lands in that
  contact's chat; and once a name is kept as a group with no one-person chat beside it, a later read that looks like
  one person is still taken as that group. Known gap: a group whose name is exactly its only recent speaker's name,
  read that way the first time, is read as that person, and lines kept from such a read stay with them when a later
  read shows the group.
- A bubble that is not handed over (a photo, a voice note) still stood in the chat: the message after it carries
  `gap`, and the twin settles no draft across it.

Paths the window gives are checked as knowledge sources are (inside the home folder, not hidden, not system
folders). The words of other people never appear in a log line or an error.

Reading an export, "Delete everything" and turning the twin off take turns in `TwinService`: an import in flight
finishes, then the delete or the switch runs, so nothing is written after either. A draft and a quiz round, which
are written when the model has answered, wait their turn the same way. The Downloads watch looks only at
plain files (never a link), asks again before each file whether it is still wanted, and never throws.

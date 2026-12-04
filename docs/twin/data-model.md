# Twin: data model

One SQLite file, `twin.db`, in the host's data folder (Ava Brain's, mode 0600). Node's built-in `node:sqlite`, no
dependency. A separate file from `ava.db` on purpose: "delete everything" is closing and removing one file, and the
standalone product takes the same file with it.

`meta.schema` holds the schema's number; `twin/src/store/schema.ts` holds one migration per number, applied in order
when the file is opened. A migration only adds; a breaking change copies into a new table.

## Tables

### What came in

| Table | Holds | Notes |
|---|---|---|
| `sources` | One row per export or live feed: `kind`, `label`, `origin` (the path, or `live`), `fingerprint`, `status` (`reading`, `ok`, `failed`), `cloud` (0/1: may a cloud model see drafts built from it), counts, `error` | Deleting a source deletes its rows below |
| `conversations` | `source_id`, `platform`, `key` (the platform's thread key), `title`, `is_group`, `handle_id` (the other person's handle, for a one-to-one chat; the person is the handle's), `read_at` (when it was last read: now for a live read; for an export, its newest message, since that is all that is known of when it was made) | `(platform, key)` is unique: an export and a live read of the same chat are one conversation |
| `messages` | `conversation_id`, `source_id`, `handle_id` (who sent it; null for the user), `mine`, `at`, `timed` (0 for a live read that gave no time), `text`, `kind` (`text`, `media`), `hash`, `key` | `key` is unique: conversation + side + minute + a hash of the words. A message seen twice is stored once, under the source that brought it first. A live read without a time is stored once per chat and side, and takes its time when an export later shows the same words. Lines an app wrote itself are not stored |
| `handles` | `person_id`, `platform`, `kind` (`phone`, `email`, `username`, `name`), `value` (normalised), `display`, `how` (`seen`, `profile`, `stated`, `user`) | A number, an address or a username is unique per platform. A name is not: two people can be saved under the same name, so a name is unique only per person |
| `handle_sources` | which sources showed a handle | a handle goes when its last source goes |

### People

| Table | Holds | Notes |
|---|---|---|
| `people` | `name`, `name_by` and `grp_by` (`twin` or `user`), `grp` (`family`, `friend`, `work`, `customer`, `other`), `hints` (labels from their card: a company, "Family", "close friend"), `never` (never twin: 0, 1 said by the user, 2 covered by an open same-name question), `autopilot` (reserved, always 0 in phase 1), `ava_id` (the Ava person this is) | A group or a name the user set is never overwritten |
| `links` | A pair of people the linker thinks are the same: `score`, `signals` (which rules fired), `state` (`open`, `same`, `different`) | `open` rows are the questions shown to the user |
| `merges` | What a merge moved (`kept`, `dropped`, the handles moved, the signals) | the record an undo will read (the call is phase 2) |
| `apart` | Two handles the user said are not the same person | checked before any link; survives rebuilds |

### Voice

| Table | Holds | Notes |
|---|---|---|
| `pairs` | The reply index: `person_id`, `conversation_id`, `incoming` (what they said), `reply` (what the user answered), `at`, `weight`, `origin` (`history`, `feedback`) | rebuilt from `messages`; `feedback` pairs are kept across rebuilds |
| `style_models` | `version` (1, 2, 3…), `algo` (the style code's version), `built_at`, `active`, `messages`, `first_messages` (how many there were when the version was first built), `note` | one active row |
| `style_cards` | `model_id`, `scope` (`all`, `group:friend`, `person:<id>`), `messages`, `card` (JSON: the measured features) | a card per scope per version |
| `style_rules` | `scope`, `text`, `at` | the user's own rules; not versioned, always applied |

### Predicting and learning

| Table | Holds | Notes |
|---|---|---|
| `drafts` | `person_id`, `incoming`, `candidates` (JSON: words, predictor, score), `model_version`, `generator` (`none`, `local`, `cloud`, or `host` when Ava's own model wrote it), `sensitive`, `at` | what was offered. A moment with no draft is kept too, so the user's own words for it can be learned |
| `feedback` | `draft_id`, `person_id`, `kind` (`used`, `edited`, `rejected`, `not_me`), `final` (the words the user went with), `note`, `model_version`, `at`, `how` (`told`: the user pressed it; `seen`: read off what they sent in the chat), `source_id` (for `seen`: the source that read was of; removing it removes the words) | append-only; the raw material for every later improvement |
| `quiz_rounds` | `pair_id`, `person_id`, `incoming`, `real`, `draft`, `real_first`, `predictor`, `model_version`, `answer`, `correct`, times | one row per question; unanswered rows can be asked again, `answer = 'skipped'` ones are neither counted nor asked again |
| `settings` | key and JSON value: `enabled`, `my_names`, `dial_code`, `auto_import`, `cloud_drafts`, … | |

## What "learned from the user only" means in the tables

- `style_cards` and `style_rules` are built only from `messages` where `mine = 1`.
- `pairs.incoming` is someone else's words. It is used to find a similar moment and is shown to a generator as the
  message being answered. It is never counted into a card and never offered as wording.
- A reply the user gave to one person only belongs to that conversation: it is offered again to that person, never
  to anyone else, and is not shown as an example of how the user talks. A short phrase with no number in it that the
  user has said to several people is how they talk, and may be offered to anyone.
- Nothing is derived per other person except: their handles, the group the user's own style towards them suggests,
  and timing counts (how long the user takes to answer them). No table describes how they write.

## Versions

- **Schema:** `meta.schema`, migrations in code.
- **Style model:** a new version is a new `style_models` row and its cards, with `active` flipped. Old versions stay
  (the newest ten are kept). `drafts`, `feedback` and `quiz_rounds` record the version that produced them, so
  quality can be compared between versions on real use. A version is new when the user asks for a rebuild, when the
  measuring code changed, or when their messages grew by a quarter since the version was first built. Smaller changes
  (one more chat, a merge, a live read) measure the active version again in place, so versions stay few and
  comparable.
- **Algorithm:** `STYLE_ALGO` in `twin/src/voice/card.ts` is bumped when the features or their maths change. Cards
  built by an older algorithm are built again, as a new version, when the file is opened.

## Deleting

- **One source:** its messages, its conversations left empty, handles no other source showed, people left with no
  handle, then pairs and cards are rebuilt. Feedback and quiz rows about a deleted person go too.
- **Never twin:** the person's pairs, drafts, feedback and quiz rows are deleted and they are skipped from then on.
  Their messages stay as an imported source until that source is deleted. `people.never` is 1 for them. A same-named
  account on the same app that the user has not yet told apart may be the same person read another way, so it is
  covered (`never` = 2): no draft and no learning meanwhile, and nothing of it deleted. The cover lifts when the
  user answers "different", takes the "never" back, or allows drafts for that account; "same" joins the two, and
  the joined person is never twin.
- **One person:** their one-to-one chats and messages, their handles, what was learned from them, and the person.
- **Everything:** every table is emptied and the file is vacuumed; the host may remove the file.

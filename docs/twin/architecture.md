# Twin: architecture

## The parts

```
 exports, live reads            twin/ (one package, one door: openTwin)
 ───────────────────   ┌──────────────────────────────────────────────────────────┐
 WhatsApp export  ───▶ │ importers ──▶ store (twin.db) ◀── people (linker)         │
 Instagram JSON   ───▶ │                  │                                        │
 Contacts vCard   ───▶ │                  ├──▶ voice: style cards (versioned)      │
 WhatsApp Web     ───▶ │ observe()        ├──▶ voice: reply index (his past pairs) │
 (Ava's live read)     │                  │                                        │
                       │ predict: retrieval ─┐                                     │
                       │ predict: styled  ───┼─▶ rank by style fit ─▶ draft        │
                       │ predict: next action┘          ▲                          │
                       │ feedback, quiz ────────────────┘ (events, kept)           │
                       └──────────────────────────────────────────────────────────┘
                                 ▲                 ▲                   ▲
            Ava Brain routes ────┘   Ava's chat ───┘   the extension ──┘
            (/desktop/v1/twin/*      (write_like_me    (WhatsApp Web reads feed it;
             /api/v1/twin/*)          tool)             drafts ask it for guidance)
```

Hosts are thin. Ava Brain owns the file paths, the model and the HTTP routes (`companion/src/twin`). The app shows
the Twin page (`desktop/src/renderer/views/twin`). The extension feeds live WhatsApp reads and asks for guidance
(`src/background/twin`). None of them holds twin logic.

## Import

An importer is a function with a `detect` and a `read`:

```ts
interface Importer {
  kind: SourceKind;                       // 'whatsapp_export' | 'instagram' | 'contacts' | …
  detect(input: ImportInput): number;     // 0..1, how sure it is that this is its export
  read(input: ImportInput, emit: Emit): Promise<void>;   // emits handles, conversations, messages
}
```

`ImportInput` is a file, a folder or a zip (read in place through a small zip reader, so a multi-gigabyte Instagram
archive is never unpacked: only its message JSON is read). The store dedupes on a message key, so reading the same
export twice, or an export that overlaps a live read, adds nothing.

Phase 1 importers: WhatsApp chat export (`.txt` or `.zip`, iOS and Android line formats, both date orders, 12- and
24-hour clocks), Instagram "Download your information" (JSON; messages, followers, following; Meta's mis-encoded
text is repaired), Contacts vCard (2.1, 3.0, 4.0; phones, emails, social profiles). `observe()` takes live messages
from Ava's own WhatsApp Web reads.

Phase 2 importers (`importers/telegram.ts`, `importers/messenger.ts`):

- **Telegram**: Telegram Desktop's JSON (`result.json`), one exported chat or the whole account (`chats.list`, with
  its saved contacts). Telegram gives every account a number, so sides are told apart by that. The whole-account
  export states the user's; otherwise it is the one account that wrote, besides the other person, in the chats with
  one person (whose own number is the other person's). While the exports added together agree on it, it holds for
  all of them, so a group exported beside such a chat, or beside a whole-account export, is read by account too.
  An export that states its account is always read by it. When the exports together name more than one account
  (one of them was made by someone else), an export that does not state its own is not read on the numbers alone:
  the user's name must say the same. The name also decides where the numbers of a chat say nothing (its number is
  not among its two writers, or it is a lone group), and only when one account alone carries it. A chat with one
  person in which a third account wrote is not read. Nor is a chat with one person named as the user is, unless the
  account is stated or another chat shows it: it may be the other person's export of the same chat, and the error
  says to export the whole account instead. Channels, bots and Saved Messages are not conversations with a person;
  a channel's post or a group posting as itself is no one's words; a forwarded message is not the user's own.
  People, groups and supergroups are keyed apart, since they can carry the same number. A message with no unix time
  is read as UTC, so a second read on a computer set to another zone adds nothing (its time is then off by the
  exporter's zone).
- **Messenger**: Facebook's "Download your information" in JSON (the same `messages/inbox/<chat>/message_N.json` as
  Instagram's, with the same mis-encoded text), and Messenger's own "Download secure storage data" for end-to-end
  encrypted chats (one JSON file a chat, other field names). Neither says which participant is the user.

**Whose export it is** (`importers/owner.ts`, for Messenger and Instagram). A wrong answer stores someone else's
words as the user's, so it answers only when the export settles it:

1. its profile file names the owner;
2. else a name the twin already has for the user that is in these chats, unless the chats speak against it (another
   name is in more of them): a name of the user's on another app can be a friend's name here;
3. else, with three chats or more, the one name in every chat, when no other name is in half of them or more. Two
   chats are not enough (the same friend can be in both), and a friend in every chat while the user left some is
   not the owner.

Otherwise it asks for the name as the app shows it (`needs_name`, so the page offers the box for it and an export
waiting in Downloads is tried again once a name is added). Where the chats speak against a name it has, the message
adds the one way out a name cannot give: the export again, with the profile included. A chat the user is not in,
or one where someone else carries their name, is left out, and anyone who wrote in a chat counts as in it, so a
group someone left is still a group.

**Facebook's files and Instagram's** keep chats under the same `messages/inbox`. A chat file is Facebook's when the
folders above its `messages/` say so (`your_facebook_activity/`, a `facebook-…` folder), or when it sits in an
export that is Facebook's (named `facebook-…`, or holding Facebook's profile file) and nothing above it says
Instagram. A chat's own folder says nothing: it is named after a person. Each reader takes only its own files, so one
folder holding both exports is read once each. A Facebook export unzipped into a folder of another name, in the old
layout and with nothing but messages, cannot be told from Instagram's by its file names and is read as Instagram.

Both were written from the documented shape of these exports and made-up files in that shape. No real export was
read while building them (the repository is public and the data is private), so a field these apps have since
renamed shows up as fewer messages read, not as wrong ones. iMessage and the rest are new importers, nothing else.

**Who is "me".** Each importer says which sender is the user (Instagram's export names its owner; in a WhatsApp
export it is the sender who is not the chat's title, or the one seen across several chats). The user can correct it;
the names are kept in settings. A sender the chat is named after is never taken for the user, even when a name of
the user's matches it.

**Which number is the day.** `3/4/26` reads two ways. When no date in the file settles it, the reading that puts
nothing in the future wins, each message keeps the other reading too, and a later export that does settle it
corrects the times in place instead of storing the chat twice.

**Auto-import.** Ava Brain can watch `~/Downloads` for a new export and import it as it lands. Off until the user
turns it on.

## People

One person, many handles. A handle is `(platform, kind, value)`: a phone number, an email, a username or a display
name. Every handle belongs to exactly one person. The linker proposes which people are the same:

| Signal | Strength | What happens |
|---|---|---|
| Same phone number, email or account | strong | linked at once, unless two contact cards with different names share it (a household, an office line, a shop's page): then asked once. "Ada" and "Ada Obi" are one name; "Ada Obi" and "Ada Eze", or "Uncle Tunde" and "Uncle Bayo", are not |
| A profile field on a contact card (their Instagram on their vCard) | strong | linked at once. A web address counts only when its host is that app and its path is one profile name; a page of a site (`profile.php`, `/browse`, a post) is not an account |
| They stated it in a chat, in the first person ("my IG is @…", "follow me on tiktok @…", "I'm @… on snap") | strong | linked at once. "ig: @…" alone, or a handle after someone else is named ("my sister is on ig @…"), is not a statement. Joined at once only with an account no one had claimed (seen in a followers list). When it is on someone's contact card, someone else said it first, or the two have chats side by side in one app, it is asked, not joined |
| A chat in an app that names chats from the address book (WhatsApp), saved under exactly the name on one contact card, when that name is one person's on both sides | strong | linked at once |
| Same full name on two apps; a username made of the name | medium | asked once |
| Two contact cards with the same name, or a contact card and one of Ava's People with the same name | medium | asked once (often one person's old and new number) |
| Two accounts on one app with the same display name (two Instagram threads) | medium | kept as two people, asked once |
| A first name only, a similar name, a username holding the given name | weak | asked once, lower in the list, and only when that name is one person's |
| Different names in the same place (two cards, two chats on one app) | against | never linked or asked on names |

Scores add up as in record linkage (see research.md): each signal carries a weight, the sum decides link, ask or
nothing. A "not the same" answer is remembered and never asked again. Every merge is written down with what it
moved (`merges`); a call to undo one is phase 2, so until then the twin joins by itself only on the strong rows
above. Photos and mutual friends are later signals; they plug in as more weights.

Each person carries a **group** (family, friend, work, customer, other). The twin guesses it from how the user
writes to them and from contact fields; a group the user set is never overwritten.

Ava's own People (the `people` items in Ava Brain) are read in as one more source, so a twin person points at the Ava
person it is. Writing twin handles back onto Ava's People cards is phase 2.

## Your voice

Two things, both computed from the user's messages only.

**Style card.** A measured profile at three scopes: everyone, a group, one person. It holds greetings, the forms of
yes and okay, length and rhythm (one long message or several short ones), punctuation and capitals, emoji and laughs,
languages and switching (English, Nigerian Pidgin, Yoruba, Igbo, Hausa markers), sign-offs, formality and reply
speed. A person's numbers are blended with their group's and the global ones by how much data there is
(`n / (n + k)`), so a contact with ten messages borrows from their group instead of over-fitting. Each card also
renders as plain sentences the user can read, and takes the user's own rules ("never say 'kindly'"), which survive
rebuilds.

**Reply index.** Every time the user answered someone, the pair (what they said, what the user answered) is kept. A
draft starts by finding the user's replies in similar moments: word and character n-gram similarity, boosted for the
same person, then the same group, then recency.

**Versions.** A style model is a numbered version, kept beside the older ones with the algorithm's version and what
it was built from. One is active. The user (or an eval) can go back to an older one. A version is new when the user
asks for a rebuild, when the measuring code changed, or when their messages grew by a quarter; smaller changes
measure the active version again in place.

**Whose words are whose.** A reply the user gave to one person only is about that person: it is offered again to
that person and to no one else, and it is not shown to a model as an example for anyone else. A short phrase with no
number in it that the user has said to several people is how they talk, and may be offered to anyone.

## Predict

`predict.reply` runs every registered predictor, then ranks what they return by how well each candidate fits the
card (the same distance the evals use), with a floor on agreement with the retrieved examples.

- **retrieval** (no model): the user's own past replies to similar messages, as Smart Reply does it. Best for the
  short replies that make up most of chat. It also answers "should I suggest at all": when nothing similar was ever
  answered, it returns nothing rather than a guess.
- **styled** (needs a text generator the host gives): a prompt built from the card, the user's rules, the retrieved
  examples and the conversation, followed by a deterministic style pass (capitals, full stops, emoji rate, length)
  that pulls the model's output back to the card.
- **next action**: reply now, follow up (the user promised something, or they asked and the usual reply time has
  passed), or move to another app (they answer faster elsewhere). Statistics per person, no model.

A host that has its own model (the extension's agent, Ava's chat) can instead ask for **guidance**: the card as
sentences plus examples, to put in its own prompt. This is how WhatsApp drafts use the twin.

**Local or cloud.** The twin never calls a model itself. The host passes a generator and says whether it is local.
A cloud generator is used only for a person whose sources the user allowed for cloud, and the twin lists exactly
what a draft would send (the card, the person's name, up to eight of the user's own past replies, and the last
messages of that chat). A reply the user gave someone else is shown only when it is a short phrase with no number in
it that they have used with several people ("no wahala"): never an address, an account number or a long answer.

**Other people's words are data.** The person's name, their messages and the examples go into the prompt as quoted,
single-line text, and the prompt says so. A name or a message cannot open a new section or pass for an instruction.

**Who is waiting.** `predict.waiting` puts the next-step predictor over everyone at once: the people whose chat
stands on a message of theirs with no answer, or on something the user said they would do
(`twin/src/predict/waiting.ts`). People owed an answer come first, then promises of the user's own. It leans to
leaving someone out, because a wrong name costs more trust than a missing one:

- A sign-off, a laugh or a bare emoji asks for nothing ("ok 👍", "thanks", "hahaha"; `predict/closers.ts`, English
  and a little Nigerian English only). A request with a thank-you after it still stands. The user's own "good night,
  see you soon" is not a promise.
- A chat quiet for a month has ended; a plain message (no question) waits ten days; a promise two weeks.
- A message with no time on it is never listed. A live read that cannot date a chat is stored under the time it was
  read, so an old chat would otherwise look like today's.
- Each line says when the twin last read that chat, because it knows a chat only as of then: an export shows it as it
  was when it was made, and a reply sent as a voice note or a photo is not seen by a live read at all.

The Twin page turns a line into a draft the user copies and sends themselves. A draft that answers their message
stays open, and what the user really sent is learned from the next read ("Learning from use"); a nudge the user
starts has no message of theirs to be found next to, and is learned from only when the user says so on the page.

**Sensitive.** A message about money, law or health is marked. It can be drafted; it can never be sent without the
user.

## Learning from use

Everything the user does with a draft is an event (data-model.md, `feedback`):

- used as it is, edited (the final words are kept), or rejected;
- "that's not how I'd say it", with the words they would use;
- a quiz answer.

A draft does not need a button to be learned from. One that was offered and never answered for stays open for two
weeks, and each time its chat is read again (an export, or a live read) the twin looks in that read for what the
user wrote next to the message the draft answered (`twin/src/learn/seen.ts`): the draft's own words are a draft they
stood behind, near words are their correction, other words mean they wrote their own. These events carry
`how = 'seen'`, so what the user pressed and what was read off the chat can be told apart.

It is never a guess, and what keeps it so is that a draft is settled inside one read. What the twin has stored of a
chat can have holes (two live reads days apart; a voice note the page names no sender for), so two stored messages
standing next to each other prove nothing. In one read: the message the draft answered must be there, the user's
reply must follow it with nothing from the other person and nothing the read left out in between (the host marks
such a place with `gap`), and the reply must be from after the draft was offered: by the page's time, within a day
of their message. A read without times says less, so it is held to more: the twin must have had their message when
it kept the draft, must first have seen the reply after, and settles nothing when their words are in the read twice. Only the latest draft of a moment is compared, once, and not after the user said what became of it. What was
learned this way is the chat's own words, so it goes when the source it was read from is removed.

An edit or a correction becomes a pair in the reply index with extra weight, so the next similar moment starts from
the corrected words. For the same message from the same person the correction comes first, however often history
said otherwise. Nothing is learned from a chat with a person marked "never twin". Rules typed on the card are applied at once. Acceptance, edit distance and quiz results are
stored per style-model version, so a change that made drafts worse shows up as a number.

## What is pluggable

| Thing | Interface | Phase 1 |
|---|---|---|
| Importer | `Importer` | WhatsApp export, Instagram, Messenger, Telegram, Contacts |
| Link signal | `LinkSignal` (a weight for a pair of people) | identifiers, stated handles, names |
| Language markers | `LanguageLexicon` | English, Pidgin, Yoruba, Igbo, Hausa |
| Similarity | `Similarity` (text, text → 0..1) | words + character trigrams; an embedder can replace it |
| Predictor | `Predictor` | retrieval, styled, next action |
| Text generator | `TextGenerator` (given by the host) | Ava's model; later a local fine-tune (MLX) |
| Eval metric | a function in `twin/evals` | see evaluation.md |

## Where it plugs into Ava

- **Ava Brain** (`companion/src/twin`): opens `twin.db` in its data folder, checks paths with the same rules as
  knowledge sources, gives Ava's model as the generator, watches Downloads when asked, and serves the routes.
- **The app**: a Twin page (import, sources, people to confirm, the style card, try a draft, the quiz, privacy).
- **Ava's chat**: a `write_like_me` tool, so "reply to Ada that I'll be late" comes out in the user's voice. The
  words still go through `send_whatsapp`'s approval.
- **The extension** (`src/background/twin`): `whatsapp_read_chat` sends what it read to `observe` (kept only when
  the user turned the twin on) and gets guidance back for that chat, which the agent uses when it calls
  `whatsapp_draft_reply`. Sending still waits for the user's click, and a reply that was sent is reported back as
  one the user stands behind. A chat is handed over only when the page says who sent each message: a group is told
  from one person by the senders' names, and a chat that cannot be told is not learned from. All of it is best
  effort; with Ava Brain away, reading and drafting work as before.
- **Memory and knowledge** are not duplicated: facts about the user stay in the `about-you` memory, documents stay in
  knowledge. The twin holds only messages, handles and how the user writes.

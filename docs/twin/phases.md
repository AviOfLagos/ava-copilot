# Twin: phases

Each piece is one pull request into `feat/restyle`, with tests and evals, a review, green CI, then the app is
rebuilt and the piece is checked in the installed app.

## Phase 1: it works on WhatsApp, Contacts and Instagram

| PR | What | Where |
|---|---|---|
| 1 | These docs. The `twin/` package: store, importers (WhatsApp export, Instagram, Contacts), people linking, style cards and versions, the reply index, predictors (retrieval, styled, next action), feedback, the quiz, the eval harness and its CI job | `docs/twin`, `twin/`, `.github/workflows/ci.yml` (one job) |
| 2 | Ava Brain: `twin.db`, the routes, path checks, Ava's model as the generator (local, or cloud when allowed), Downloads watching, Ava's People as a source, `write_like_me` in Ava's chat. The Twin page in the app | `companion/src/twin`, `desktop/src/renderer/views/twin`, `src/shared/lib/protocol/twin.ts` |
| 3 | The extension: WhatsApp Web reads feed the twin; WhatsApp drafts get the twin's guidance; a used or edited draft is reported back | `src/background/twin`, a few lines in `src/background/whatsapp/actions.ts` |

Done when: the user imports a WhatsApp chat, a contacts file and an Instagram export on the Twin page; sees the
people it linked and answers its questions; reads a style card that describes them; gets a WhatsApp draft that uses
it; and plays the quiz.

## Phase 2: more of the user's life, and learning from every draft

- Importers: Telegram (JSON), Facebook/Messenger (same shape as Instagram), iMessage on the Mac (`chat.db`, needs
  Full Disk Access, asked for on the page).
- Draft inbox: drafts for waiting chats, across apps, each with "use", "fix" and "that's not how I'd say it".
- The draft the user actually sent is compared with what was offered, without them pressing anything.
- Twin handles written back to Ava's People cards (through the extension's `people.observe`), and the People page
  showing them.
- Undoing a merge (the `merges` table already records what each one moved), and folding a live-read chat into the
  export's chat when the user says the two are one person: until then that person's replies in it are counted twice.
- Relationship memory: promises ("I'll send it tomorrow"), last contact, who is waiting.
- A weekly quiz nudge in the Inbox; the quiz result on the page per version.

| PR | What | State |
|---|---|---|
| 5 | Learning from what was really sent: open drafts are settled from the chat (`learn/seen.ts`, `feedback.how`), the extension tells the twin a draft is in the WhatsApp box, the page says how many were learned that way; live groups keyed apart from same-named people | done |
| 6 | Who is waiting: `predict.waiting`, a list across people with the next step and, on the Twin page, the likely reply to copy, "That's me" and "Teach it". A copied draft that answers their message stays open and is learned from what was really sent (PR 5); a nudge the user starts is not. `conversations.read_at` says how fresh each line can be | done |
| 7 | Importers: Telegram (Desktop JSON, one chat or the whole account) and Messenger (Facebook's JSON and the secure-storage download), with tests and evals on made-up exports; the page says how to get each | done |
| 8 | Importer: iMessage on the Mac (`chat.db`, Full Disk Access asked for on the page) | after |

## Phase 3: acting across apps

- "Tag Tunde on IG", "message Ada where she answers": `people.resolve` and the next-action predictor, carried out by
  the extension in the user's browser with approval.
- Importers: Snapchat, X, LinkedIn, TikTok, Gmail (mbox or Ava's Gmail connection).
- Autopilot per contact, with the hard stops (money, legal, medical; anyone on the never-twin list), a daily cap, and
  an optional "sent by Ava" label.
- Photo and mutual-friend signals for linking.

## Phase 4: its own model, its own product

- An optional local fine-tune (MLX, a 3–8B model) as one more `TextGenerator`, scored by the same evals and the same
  quiz against levels 1 and 2 before it is offered.
- An embedder as a `Similarity` plug-in, if the evals show it beats words and trigrams.
- The Ask-my-twin page and business mode.
- The split: `twin/` is already a package with one door. It needs a host (a small app, or Ava Brain as it is) and
  the legal work (privacy policy, consent, GDPR and Nigeria's Data Protection Act 2023) before anyone else's data
  goes through it.

## Open questions for Avi (defaults in brackets)

1. Should the twin learn from WhatsApp Web chats Ava reads for other reasons, or only from chats opened to learn?
   [Every chat Ava reads, once the twin is on; never-twin people are skipped.]
2. May drafts use Ava's cloud model? [Off. Local model or the no-model predictor until switched on per source.]
3. Watch Downloads for exports? [Off until switched on.]

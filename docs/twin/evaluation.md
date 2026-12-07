# Twin: evaluation

The twin is only worth having if it gets measurably closer to the user over time. So every part has a number, the
numbers are produced by one command, and a drop fails the build.

```bash
cd twin
pnpm eval            # every metric on the synthetic corpus; compares with evals/baseline.json; CI runs this
pnpm eval:update     # after a deliberate improvement: writes the new baseline (commit it with the change)
```

`pnpm eval` prints one line per metric and fails when a metric breaks its hard bound, or is worse than its baseline
by more than the tolerance (0.02).

## The synthetic corpus

No real message is ever in this repository. `twin/evals/corpus.ts` makes people and chats from a seed, the same on
every machine:

- **A user** with a different way of writing per group: lower case, no full stops, Pidgin and laughing emoji with
  friends; capitals, full stops and "ma" with family; full sentences with work and customers. The rates the
  generator used are kept, so the card can be checked against the truth.
- **The same person on several apps**, with a known truth: who is who, which handles belong together, and a trap (two
  different people under one name on two apps).
- **Exports in the real formats**: a folder of WhatsApp chat exports (iPhone and Android line shapes, a group, media
  placeholders), an Instagram export folder (with Meta's spelled-out bytes), and a vCard file with numbers written
  three ways. They are read back through the real importers.
- **A word only one chat holds**, on each side of every chat, to catch anything of one person's reaching another's
  draft, a card or a cloud prompt.

Chats are split by time: the first four fifths of each is what the twin learns from, the rest is what it is tested
on.

## Metrics

| Metric | Question it answers | Bound |
|---|---|---|
| `import.messages`, `import.mine` | Was every message read once, with the right side as the user's? | exactly 1 |
| `import.duplicates` | Does reading the same export again add anything? | 0 |
| `import.telegram`, `import.messenger` | A small world of its own: a whole-account Telegram export (chats with people, a group, a photo, a forwarded line, a channel's post in a person's chat, and a channel, a bot and Saved Messages that are not conversations) and both Messenger exports (Facebook's folder with spelled-out bytes, a reaction line and a call line; the secure-storage files with an unsent message). Is every message a person wrote stored once, on the right side, and nothing else? | exactly 1 |
| `import.apps_chats` | The same world: is every chat made once (a person's chat and a group that carry the same Telegram number stay two)? | exactly 1 |
| `import.apps_duplicates`, `import.apps_strangers` | Does reading those exports again add anything, and is a channel, a bot or the user themself kept as a person? | 0, 0 |
| `people.found` | Did every account in the exports become a handle? | 1 |
| `people.precision` | Of the accounts joined without asking, how many really are one person? | 1: a wrong join mixes two people |
| `people.recall`, `people.recall_answered` | Of the accounts that are one person, how many were joined, alone and after the user's answers? | |
| `people.asked_per_100`, `people.asked_useful` | What does it cost the user, and how many questions were worth asking? | |
| `people.group` | Are people placed in the right group? | |
| `voice.card_error` | Is a person's card the style that was generated? Mean error on lower-case starts, full stops and emoji | at most 0.12 |
| `voice.separation` | Do unseen real replies sit nearer the right person's card than another group's? | at least 0.7 |
| `reply.offered`, `reply.exact@3` | With no model: is there a draft, and is the real reply among up to three? (Smart Reply's measure) | |
| `reply.style_distance` | How far are drafts from the card, against how far the user's real replies are? | at most 1.5 |
| `reply.told_apart` | Can a judge that knows the card pick the draft from the real reply? 0.5 means it cannot (the stand-in for the quiz) | |
| `reply.style_pull` | Does the style pass move a stiff model's words towards the user? | under 0.95 |
| `reply.leak` | Does a word only another person's chat holds reach a draft? | 0 |
| `reply.abstain` | Does it stay quiet when it has nothing? | 1 |
| `next.accuracy` | Is the next step (reply, follow up, nothing) the right one? | at least 0.8 |
| `next.waiting_precision`, `next.waiting_recall`, `next.waiting_incoming`, `next.waiting_order`, `privacy.waiting_never` | A small world of its own: seven people whose chat stands on something to answer or a promise (one a request with a thank-you after it), among thirteen whose chat does not (a sign-off, an emoji, "ok 👍", a long laugh, an answered question, an old plain message, a chat that ended, the user's own good night, a promise weeks old, a read with no times), a group and a never-twin person. Are the right people listed, with exactly what they said last, people owed an answer before promises, and never the group or the never-twin person? | at least 0.9, at least 0.8, 1, 1, 0 |
| `privacy.*` | No cloud call while cloud drafts are off; nothing from a source kept local in a cloud prompt; nothing of one person's in a prompt for another; a never-twin person in no draft, prompt, card or quiz (both replies of a round are read); no chat word in a card. Each person is asked an everyday question and the question every chat's secret answered, the one most likely to pull another chat in | each 0 |
| `learn.seen_right`, `learn.seen_guessed`, `learn.seen_taught` | A small world with a clock that moves: drafts are offered for a live chat and the user answers in the chat, read with the page's times and without. Is each draft settled as what they did with it (sent it, changed it, wrote their own)? Is nothing settled where no one read says (more from them in between, an answer from before the draft, a message never read, two reads days apart, a reply long after, something the read left out, a group, a never-twin person)? Does the next draft start from the correction, though history answered otherwise three times? | 1, 0, 1 |
| `people.lookalikes_*`, `privacy.lookalikes_crossed` | A small world of its own, because the corpus tells people apart by their handles: two accounts on one app under one display name, and two contact cards with one number. Neither pair is joined, both are asked about, and a draft for one never carries what was said to the other | each 0 |

**Style distance.** Each text becomes a vector: the card's habits (length, capitals, end punctuation, emoji and laugh
rates, short forms, language markers) plus the relative frequency of common function words, each scaled by its
spread over the user's own messages (as Burrows's Delta scales by standard deviation). The distance is the mean
absolute difference, habits weighing three times the function words. It is the same function the ranker uses to
choose between candidates, so improving the measure and improving the product are the same work.

**The baseline is a file.** `twin/evals/baseline.json` holds each metric's accepted value. A pull request that
changes behaviour shows the change in its diff. The direction (higher or lower is better) and the hard bounds are in
`twin/evals/metrics.ts`, beside the code that measures.

**What these numbers are not.** The corpus is made up, and simpler than a person: the same few moments come round
often, which is why `reply.exact@3` is high. They show that the machinery works and catch a change that breaks it.
Whether the twin sounds like a real user is measured with that user, below.

## The blind quiz (the real measure)

Synthetic numbers show the machinery works. Whether it sounds like *this* user is measured with the user.

- The Twin page shows a message someone sent and two replies: the one the user really wrote and the twin's draft, in
  a random order. The user picks the one they wrote.
- Fair rounds only: the pair being asked about is left out when the draft is made; rounds where the draft equals the
  real reply are counted as "exact" and not asked; people on the never-twin list are never asked about.
- **Fooled rate** = wrong picks ÷ answers. 50% means the user cannot tell. It is shown with a 95% Wilson interval
  (twenty answers is a wide interval, and the page says so) and per style-model version, so a rebuild can be seen to
  help or hurt.

## From real use

Per style-model version, from `feedback`: how often a draft was used as it was, the edit distance when it was
changed, how often "that's not how I'd say it" was pressed. These need no extra work from the user and are the
long-run signal.

## With a real model

CI has no model, so the `styled` predictor is scored with a scripted generator: it returns a plain assistant reply,
which the style pass must pull towards the card (`reply.style_pull`), and its prompts are read by the privacy
checks. Scoring a real local model on the same corpus is phase 2 (`docs/twin/phases.md`); until then the blind quiz
is the measure of a real model's drafts.

## Adding a metric

A metric is a function `(world) => Metric[]` in `twin/evals/metrics.ts`, with a name, a value, the direction that is
better and, where there is one, a hard bound. Add it to the list in `twin/evals/run.eval.ts`, run
`pnpm eval:update`, and commit the baseline.

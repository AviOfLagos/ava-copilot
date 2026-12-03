# Twin

A digital twin of how one person writes and acts. It reads their own chat exports, works out who is who across apps,
learns how they write to each person, and drafts what they would likely say or do next. It runs on their computer
and never sends anything.

This is its own package so it can become its own product. Ava is the first host; anything else can be one. The whole
surface is one call:

```ts
import { openTwin } from 'ava-twin';

const twin = openTwin({ file: '/path/to/twin.db' });
twin.settings.set({ enabled: true, myNames: ['Dayo Bello'], dialCode: '234' });

await twin.sources.add('/path/to/WhatsApp Chat with Ada Obi.zip'); // or an Instagram export folder, or a .vcf
twin.people.questions();                                            // "are these the same person?"
twin.voice.card('all');                                             // how they write, as numbers and sentences
await twin.predict.reply({ chat: 'Ada Obi', incoming: 'where are you?' });
```

The design, the data model, the API and how it is measured are in [`docs/twin`](../docs/twin/README.md).

## Rules it keeps

- It learns style only from the user's own messages. Other people's words are used to find a similar moment, never
  to learn from and never as wording.
- Nothing leaves the computer unless the host gives it a cloud model **and** the user allowed that for the source
  the chats came from.
- What the user said to one person is not offered to another.
- A person marked "never twin" gets no draft and teaches it nothing.
- It never guesses which side of a chat is the user, and never joins two people on a hunch: it asks.
- It returns words. Sending is the host's business, behind the host's own approval.

## Working on it

```bash
pnpm install
pnpm type-check
pnpm test          # unit tests, on made-up chats
pnpm eval          # every part scored on a made-up corpus, against evals/baseline.json
pnpm eval:update   # after a deliberate improvement: accept the new numbers (commit the baseline)
```

Node 24, no runtime dependency (`node:sqlite`, `node:zlib`). Every fixture is synthetic: no real message, name or
number belongs in this repository.

## Extending it

| To add | Do |
|---|---|
| An app's export | An `Importer` (`detect`, `read`) passed to `twin.sources.register`, or added in `src/importers/index.ts` |
| Evidence that two accounts are one person (a photo match, mutual friends) | A `LinkSignal` passed to `twin.people.registerSignal` |
| A language for the style card to notice | A `LanguageLexicon` in `openTwin({ lexicons })` |
| A better sense of "a similar moment" (an embedder) | A `Similarity` in `openTwin({ similarity })` |
| Another way to draft (a fine-tuned local model) | A `Predictor` passed to `twin.predict.register` |
| A number to hold it to | A metric in `evals/metrics.ts` |

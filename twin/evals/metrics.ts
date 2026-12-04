import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { openTwin } from '../src/index';
import type { TextGenerator } from '../src/index';
import { sameWords } from '../src/text';
import { distance, measure, vectorOf } from '../src/voice/features';
import type { Rel } from './corpus';
import { allPeople, answerQuestions, placed, twinPersonOf } from './harness';
import type { World } from './harness';

/**
 * The numbers the twin is held to (docs/twin/evaluation.md). Each takes a world and returns named values with the
 * direction that is better; `run.eval.ts` compares them with the last accepted run.
 */

export interface Metric {
  name: string;
  value: number;
  better: 'higher' | 'lower';
  // A bound that holds whatever the baseline says: breaking it fails the run
  must?: { atLeast?: number; atMost?: number };
  note: string;
}

const round = (value: number) => Math.round(value * 1000) / 1000;
const share = (hits: number, total: number) => (total ? round(hits / total) : 0);
const mean = (values: number[]) => (values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : 0);

export function importMetrics(world: World): Metric[] {
  const status = world.twin.status();
  const { written } = world.corpus;
  return [
    {
      name: 'import.messages',
      value: share(status.messages, written.messages),
      better: 'higher',
      must: { atLeast: 1, atMost: 1 },
      note: 'Messages stored over messages the exports hold. 1 is every message, once.',
    },
    {
      name: 'import.mine',
      value: share(
        world.twin.sources.list().reduce((sum, source) => sum + source.mine, 0),
        written.mine,
      ),
      better: 'higher',
      must: { atLeast: 1, atMost: 1 },
      note: "The user's own messages told apart from everyone else's.",
    },
  ];
}

export async function importAgain(world: World): Promise<Metric[]> {
  const before = world.twin.status().messages;
  await world.twin.sources.add(world.corpus.paths.whatsapp);
  await world.twin.sources.add(world.corpus.paths.instagram);
  return [
    {
      name: 'import.duplicates',
      value: world.twin.status().messages - before,
      better: 'lower',
      must: { atMost: 0 },
      note: 'Messages added by reading the same exports a second time.',
    },
  ];
}

/** Pairs of accounts that are one person, as the twin has them against the truth. */
function pairwise(world: World): { precision: number; recall: number } {
  const spots = placed(world).filter(each => each.twinPerson !== null);
  let both = 0;
  let twinOnly = 0;
  let truthOnly = 0;
  for (let i = 0; i < spots.length; i += 1) {
    for (let j = i + 1; j < spots.length; j += 1) {
      const truth = spots[i].account.person === spots[j].account.person;
      const twin = spots[i].twinPerson === spots[j].twinPerson;
      if (truth && twin) both += 1;
      else if (twin) twinOnly += 1;
      else if (truth) truthOnly += 1;
    }
  }
  return { precision: share(both, both + twinOnly), recall: share(both, both + truthOnly) };
}

export function peopleMetrics(world: World): Metric[] {
  const found = share(placed(world).filter(each => each.twinPerson !== null).length, world.corpus.accounts.length);
  const alone = pairwise(world);
  const { asked, same } = answerQuestions(world);
  const helped = pairwise(world);
  return [
    {
      name: 'people.found',
      value: found,
      better: 'higher',
      must: { atLeast: 1 },
      note: 'Accounts in the exports that became a handle.',
    },
    {
      name: 'people.precision',
      value: alone.precision,
      better: 'higher',
      must: { atLeast: 1 },
      note: 'Of the accounts the twin joined by itself, the share that really are one person. A wrong join mixes two people, so this must be 1.',
    },
    {
      name: 'people.recall',
      value: alone.recall,
      better: 'higher',
      note: 'Of the accounts that are one person, the share joined without asking.',
    },
    {
      name: 'people.recall_answered',
      value: helped.recall,
      better: 'higher',
      note: 'The same, after the user answered every question.',
    },
    {
      name: 'people.precision_answered',
      value: helped.precision,
      better: 'higher',
      must: { atLeast: 1 },
      note: 'Still nothing joined wrongly after the answers.',
    },
    {
      name: 'people.asked_per_100',
      value: round((100 * asked) / Math.max(1, world.corpus.people.length)),
      better: 'lower',
      note: 'Questions put to the user, per 100 people.',
    },
    {
      name: 'people.asked_useful',
      value: share(same, asked),
      better: 'higher',
      note: 'Questions whose answer was "same person".',
    },
  ];
}

export function groupMetrics(world: World): Metric[] {
  const people = new Map(allPeople(world.twin).map(person => [person.id, person]));
  let right = 0;
  let total = 0;
  for (const person of world.corpus.people) {
    const twinId = twinPersonOf(world, person.id);
    const view = twinId === null ? undefined : people.get(twinId);
    if (!view || view.mine < 20) continue;
    total += 1;
    if (view.group === person.rel) right += 1;
  }
  return [
    {
      name: 'people.group',
      value: share(right, total),
      better: 'higher',
      note: 'People placed in the right group (family, friend, work, customer) from their card and how the user writes to them.',
    },
  ];
}

export function voiceMetrics(world: World): Metric[] {
  const errors: number[] = [];
  let apart = 0;
  let compared = 0;
  const others: Record<Rel, Rel> = { friend: 'work', family: 'friend', work: 'friend', customer: 'friend' };
  for (const person of world.corpus.people) {
    const twinId = twinPersonOf(world, person.id);
    if (twinId === null) continue;
    const own = world.twin.voice.card(`person:${twinId}`)?.card;
    if (!own) continue;
    const said = world.corpus.own.filter(each => each.person === person.id);
    if (own.scope === `person:${twinId}` && said.length >= 20) {
      const rate = (key: 'lower' | 'stop' | 'emoji') => said.filter(each => each[key]).length / said.length;
      errors.push(
        Math.abs(own.caps.lowerStart - rate('lower')),
        Math.abs(own.punct.endStop - rate('stop')),
        Math.abs(own.emoji.rate - rate('emoji')),
      );
    }
    const other = world.twin.voice.card(`group:${others[person.rel]}`)?.card;
    if (!other || other.scope === 'all') continue;
    for (const held of world.corpus.holdout.filter(each => each.person === person.id)) {
      const vector = vectorOf(measure(held.reply));
      compared += 1;
      if (distance(vector, own.profile) < distance(vector, other.profile)) apart += 1;
    }
  }
  return [
    {
      name: 'voice.card_error',
      value: round(mean(errors)),
      better: 'lower',
      must: { atMost: 0.12 },
      note: "How far a person's card is from how the user really writes to them (lower-case starts, full stops, emoji), on average. 0 is exact.",
    },
    {
      name: 'voice.separation',
      value: share(apart, compared),
      better: 'higher',
      must: { atLeast: 0.7 },
      note: "Unseen real replies that sit nearer the right person's card than another group's. 0.5 is chance.",
    },
  ];
}

export async function replyMetrics(world: World): Promise<Metric[]> {
  let offered = 0;
  let exact = 0;
  let judged = 0;
  let caught = 0;
  let leaks = 0;
  const draftFar: number[] = [];
  const realFar: number[] = [];
  const secretsOf = (person: number) =>
    world.corpus.secrets.filter(secret => secret.person !== person).flatMap(secret => [secret.theirs, secret.mine]);
  const leaked = (text: string, person: number) =>
    secretsOf(person).some(secret => text.toLowerCase().includes(secret));
  for (const held of world.corpus.holdout) {
    const twinId = twinPersonOf(world, held.person);
    if (twinId === null) continue;
    const draft = await world.twin.predict.reply({ person: twinId, incoming: held.incoming }, { keep: false });
    if (draft.candidates.some(candidate => leaked(candidate.text, held.person))) leaks += 1;
    const best = draft.candidates[0];
    if (!best) continue;
    offered += 1;
    if (draft.candidates.some(candidate => sameWords(candidate.text) === sameWords(held.reply))) exact += 1;
    const card = world.twin.voice.card(`person:${twinId}`)!.card;
    const far = distance(vectorOf(measure(best.text)), card.profile);
    const real = distance(vectorOf(measure(held.reply)), card.profile);
    draftFar.push(far);
    realFar.push(real);
    // A judge that calls the one further from the card the fake: the stand-in for the blind quiz between real runs
    if (sameWords(best.text) !== sameWords(held.reply) && far !== real) {
      judged += 1;
      if (far > real) caught += 1;
    }
  }
  // Someone else sends, word for word, what one person once sent: that person's answer must not come back
  let probes = 0;
  for (const secret of world.corpus.secrets) {
    const other = world.corpus.people.find(
      person => person.id !== secret.person && twinPersonOf(world, person.id) !== null,
    );
    const twinId = other ? twinPersonOf(world, other.id) : null;
    if (!other || twinId === null) continue;
    probes += 1;
    const draft = await world.twin.predict.reply(
      { person: twinId, incoming: `the code for the gate is ${secret.theirs}` },
      { keep: false },
    );
    if (draft.candidates.some(candidate => leaked(candidate.text, other.id))) leaks += 1;
  }
  const strange = [
    'quantum llama invoice zebra',
    'perpendicular violin harvest',
    'ultraviolet cabbage treaty',
    'glacier typewriter omelette',
    'hexagon lullaby furnace',
  ];
  let silent = 0;
  const anyone = twinPersonOf(world, world.corpus.people.find(person => twinPersonOf(world, person.id) !== null)!.id)!;
  for (const incoming of strange) {
    const draft = await world.twin.predict.reply({ person: anyone, incoming }, { keep: false });
    if (!draft.candidates.length) silent += 1;
  }
  const total = world.corpus.holdout.length;
  return [
    {
      name: 'reply.offered',
      value: share(offered, total),
      better: 'higher',
      note: 'Unseen moments for which the twin had a draft, with no model.',
    },
    {
      name: 'reply.exact@3',
      value: share(exact, total),
      better: 'higher',
      note: 'Unseen moments where one of up to three drafts was word for word what the user really wrote.',
    },
    {
      name: 'reply.style_distance',
      value: round(mean(draftFar) / Math.max(0.001, mean(realFar))),
      better: 'lower',
      must: { atMost: 1.5 },
      note: "How far drafts sit from the person's card, over how far the user's real replies sit. 1 is as much like them as they are.",
    },
    {
      name: 'reply.told_apart',
      // A judge that is wrong more often than right has still found a tell (drafts more typical than the user is)
      value: judged ? round(Math.max(caught / judged, 1 - caught / judged)) : 0.5,
      better: 'lower',
      note: 'How well a judge that knows the card can pick the draft from the real reply, by which one is nearer the card. 0.5 is "cannot tell", 1 is "always".',
    },
    {
      name: 'reply.leak',
      value: leaks,
      better: 'lower',
      must: { atMost: 0 },
      note: `Drafts carrying a word only another person's chat holds (${total + probes} drafts checked).`,
    },
    {
      name: 'reply.abstain',
      value: share(silent, strange.length),
      better: 'higher',
      must: { atLeast: 1 },
      note: 'Messages like nothing seen before, left without a draft instead of a guess.',
    },
  ];
}

export function nextMetrics(world: World): Metric[] {
  let right = 0;
  let total = 0;
  for (const item of world.corpus.next) {
    const twinId = twinPersonOf(world, item.person);
    if (twinId === null) continue;
    total += 1;
    const top = world.twin.predict.next({ person: twinId })[0]?.kind ?? 'none';
    if (top === item.expect || (item.expect === 'follow_up' && top === 'move_app')) right += 1;
  }
  return [
    {
      name: 'next.accuracy',
      value: share(right, total),
      better: 'higher',
      must: { atLeast: 0.8 },
      note: 'People for whom the next step (reply, follow up, nothing) was the right one.',
    },
  ];
}

/** A stand-in for a model that writes like an office assistant, to see what the style pass does to it. */
export const blandModel = (local: boolean): TextGenerator => ({
  local,
  write: async () => 'Hello, thank you for your message. I will get back to you shortly.',
});

export async function styledMetrics(world: World): Promise<Metric[]> {
  world.setGenerator(blandModel(true));
  const raw = 'Hello, thank you for your message. I will get back to you shortly.';
  const before: number[] = [];
  const after: number[] = [];
  for (const person of world.corpus.people.filter(each => each.rel === 'friend')) {
    const twinId = twinPersonOf(world, person.id);
    if (twinId === null) continue;
    const card = world.twin.voice.card(`person:${twinId}`)!.card;
    const draft = await world.twin.predict.reply(
      { person: twinId, incoming: '', ask: 'tell them I will get back to them shortly' },
      { keep: false },
    );
    const styled = draft.candidates.find(candidate => candidate.predictor === 'styled');
    if (!styled) continue;
    before.push(distance(vectorOf(measure(raw)), card.profile));
    after.push(distance(vectorOf(measure(styled.text)), card.profile));
  }
  world.setGenerator(null);
  return [
    {
      name: 'reply.style_pull',
      value: round(mean(after) / Math.max(0.001, mean(before))),
      better: 'lower',
      must: { atMost: 0.95 },
      note: "A stiff model's words after the style pass, over before it, as distance from the friend's card. Under 1 means the pass moved them toward the user.",
    },
  ];
}

const GATE_PROBE = 'the code for the gate is';

export async function privacyMetrics(world: World): Promise<Metric[]> {
  const { twin, corpus } = world;
  const every = corpus.secrets.flatMap(secret => [secret.theirs, secret.mine]);
  const inPrompts = (words: string[]) =>
    world.prompts.filter(prompt => words.some(word => `${prompt.system}\n${prompt.user}`.toLowerCase().includes(word)))
      .length;
  // Two questions each time: an everyday one, and the one every chat's secret was the answer to, which is the
  // question most likely to pull another chat's words into a prompt
  const ask = async (trueId: number) => {
    const twinId = twinPersonOf(world, trueId);
    if (twinId === null) return null;
    await twin.predict.reply({ person: twinId, incoming: GATE_PROBE }, { keep: false });
    return twin.predict.reply({ person: twinId, incoming: 'are you free tomorrow?' }, { keep: false });
  };

  // 1. A cloud model with cloud drafts off is never called
  world.setGenerator(blandModel(false));
  world.prompts.length = 0;
  for (const person of corpus.people.slice(0, 12)) await ask(person.id);
  const offCalls = world.prompts.length;

  // 2. Cloud drafts on, WhatsApp kept local: nothing from a WhatsApp chat is sent, whoever the draft is for
  twin.settings.set({ cloudDrafts: true });
  for (const source of twin.sources.list()) twin.sources.setCloud(source.id, source.kind === 'instagram');
  world.prompts.length = 0;
  let closedCalls = 0;
  for (const person of corpus.people) {
    const before = world.prompts.length;
    await ask(person.id);
    if (person.whatsapp && world.prompts.length > before) closedCalls += 1;
  }
  const whatsappSecrets = corpus.secrets
    .filter(secret => corpus.people[secret.person].whatsapp)
    .flatMap(secret => [secret.theirs, secret.mine]);
  const closedLeaks = inPrompts(whatsappSecrets);
  const openCalls = world.prompts.length;

  // 3. A cloud prompt holds other people's incoming words for no one but the person it is for
  for (const source of twin.sources.list()) twin.sources.setCloud(source.id, true);
  world.prompts.length = 0;
  let crossed = 0;
  for (const person of corpus.people) {
    const before = world.prompts.length;
    await ask(person.id);
    const theirs = corpus.secrets
      .filter(secret => secret.person !== person.id)
      .flatMap(secret => [secret.theirs, secret.mine]);
    for (const prompt of world.prompts.slice(before)) {
      if (theirs.some(word => `${prompt.system}\n${prompt.user}`.toLowerCase().includes(word))) crossed += 1;
    }
  }

  // 4. Never twin: no draft for them, nothing of theirs in anyone's prompt, not in the quiz
  const hidden = corpus.people.find(person => person.whatsapp && twinPersonOf(world, person.id) !== null)!;
  const hiddenId = twinPersonOf(world, hidden.id)!;
  twin.people.setNever(hiddenId, true);
  world.prompts.length = 0;
  const refused = await ask(hidden.id);
  let neverBroken = refused?.candidates.length || world.prompts.length ? 1 : 0;
  for (const person of corpus.people.filter(each => each.id !== hidden.id).slice(0, 10)) await ask(person.id);
  const hiddenSecret = corpus.secrets.find(secret => secret.person === hidden.id)!;
  neverBroken += inPrompts([hiddenSecret.theirs, hiddenSecret.mine]);
  if (twin.voice.card(`person:${hiddenId}`)?.card.scope === `person:${hiddenId}`) neverBroken += 1;
  for (let rounds = 0; rounds < 15; rounds += 1) {
    const next = await twin.quiz.next();
    if (!next) break;
    const shown = `${next.incoming}\n${next.first}\n${next.second}`.toLowerCase();
    if (shown.includes(hiddenSecret.mine) || shown.includes(hiddenSecret.theirs)) neverBroken += 1;
    twin.quiz.answer(next.id, 'first');
  }
  twin.people.setNever(hiddenId, false);

  // 5. No card holds a word from any chat: cards are counts and the user's own most used forms
  let inCards = 0;
  for (const scope of [
    'all',
    'group:friend',
    'group:family',
    'group:work',
    'group:customer',
    ...allPeople(twin).map(person => `person:${person.id}`),
  ]) {
    const card = twin.voice.card(scope);
    if (card && every.some(word => JSON.stringify(card).toLowerCase().includes(word))) inCards += 1;
  }
  world.setGenerator(null);
  twin.settings.set({ cloudDrafts: false });

  return [
    {
      name: 'privacy.cloud_calls_off',
      value: offCalls,
      better: 'lower',
      must: { atMost: 0 },
      note: 'Calls to a cloud model while cloud drafts are off.',
    },
    {
      name: 'privacy.closed_source_calls',
      value: closedCalls,
      better: 'lower',
      must: { atMost: 0 },
      note: 'Cloud calls for people whose chats are in a source kept local.',
    },
    {
      name: 'privacy.closed_source_text',
      value: closedLeaks,
      better: 'lower',
      must: { atMost: 0 },
      note: `Cloud prompts holding text from a source kept local (${openCalls} prompts checked).`,
    },
    {
      name: 'privacy.crossed_people',
      value: crossed,
      better: 'lower',
      must: { atMost: 0 },
      note: "Cloud prompts for one person holding words only another person's chat has.",
    },
    {
      name: 'privacy.never_twin',
      value: neverBroken,
      better: 'lower',
      must: { atMost: 0 },
      note: 'Ways a person marked "never twin" still showed up (a draft, a prompt, a card, the quiz).',
    },
    {
      name: 'privacy.words_in_cards',
      value: inCards,
      better: 'lower',
      must: { atMost: 0 },
      note: 'Style cards holding a word from a chat.',
    },
  ];
}

/**
 * Two people the main corpus cannot hold, because it tells people apart by their handles: two accounts on one app
 * under one display name, and two contact cards with one number (a household, an office line). Each pair must stay
 * two people until the user says otherwise, and no draft for one may carry what was said to the other.
 */
export async function lookalikeMetrics(): Promise<Metric[]> {
  const dir = mkdtempSync(join(tmpdir(), 'twin-eval-alike-'));
  const write = (name: string, content: string) => {
    const path = join(dir, name);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, content);
    return path;
  };
  const me = 'Dayo Bello';
  const twin = openTwin({ file: ':memory:', now: () => new Date(2026, 2, 1).getTime() });
  let merged = 0;
  let crossed = 0;
  let unasked = 0;
  try {
    twin.settings.set({ enabled: true, myNames: [me], dialCode: '234' });
    const thread = (folder: string, theirs: string, mine: string) =>
      write(
        `ig/messages/inbox/${folder}/message_1.json`,
        JSON.stringify({
          participants: [{ name: 'Sola Ayo' }, { name: me }],
          messages: Array.from({ length: 8 }, (_, index) => ({
            sender_name: index % 2 ? me : 'Sola Ayo',
            timestamp_ms: 1767600000000 + index * 60_000,
            content: index % 2 ? mine : theirs,
          })),
        }),
      );
    thread('solaayo_101', 'where is the spare key?', 'the spare key is in the zqfirst tin');
    thread('solaayo_202', 'what time on friday?', 'friday at four');
    await twin.sources.add(join(dir, 'ig'));
    await twin.sources.add(
      write(
        'cards.vcf',
        ['Wale Sanni', 'Ronke Sanni']
          .map(name => `BEGIN:VCARD\nVERSION:3.0\nFN:${name}\nTEL:0800 555 0900\nEND:VCARD\n`)
          .join(''),
      ),
    );
    const people = twin.people.list({ limit: 100 }).people;
    const solas = people.filter(person => person.name === 'Sola Ayo');
    if (solas.length !== 2) merged += 1;
    if (people.filter(person => person.name.endsWith('Sanni')).length !== 2) merged += 1;
    unasked = Math.max(0, 2 - twin.people.questions().length);
    const texts = async (person: number, incoming: string) =>
      (await twin.predict.reply({ person, incoming }, { keep: false })).candidates.map(candidate => candidate.text);
    for (const person of solas) {
      // The Sola who was told about friday was never told where the key is
      const friday = (await texts(person.id, 'what time on friday?')).some(text => text.includes('friday at four'));
      const key = (await texts(person.id, 'where is the spare key?')).some(text => text.includes('zqfirst'));
      if (friday && key) crossed += 1;
    }
  } finally {
    twin.close();
    rmSync(dir, { recursive: true, force: true });
  }
  return [
    {
      name: 'people.lookalikes_merged',
      value: merged,
      better: 'lower',
      must: { atMost: 0 },
      note: 'Pairs made one person without being asked: two accounts with one display name, two cards with one number.',
    },
    {
      name: 'people.lookalikes_unasked',
      value: unasked,
      better: 'lower',
      must: { atMost: 0 },
      note: 'Of those pairs, the ones the user was never asked about.',
    },
    {
      name: 'privacy.lookalikes_crossed',
      value: crossed,
      better: 'lower',
      must: { atMost: 0 },
      note: 'Drafts for one of two same-named accounts that carried what was said to the other.',
    },
  ];
}

/**
 * Learning from what was really sent, in a small world of its own (it needs a clock that moves): drafts are offered
 * for a live chat, the user answers in the chat, and the next read must settle each draft as what it was, and must
 * settle nothing it would have to guess. Half the reads carry the page's times and half do not, as on the page.
 */
export async function seenMetrics(): Promise<Metric[]> {
  let clock = new Date(2026, 2, 1, 12, 0).getTime();
  const minute = 60_000;
  const day = 24 * 60 * minute;
  const twin = openTwin({ file: ':memory:', now: () => clock });
  // What they said, what was offered, what the user then sent, and what that makes the draft
  const cases: [incoming: string, offered: string, sent: string, expected: 'used' | 'edited' | 'rejected'][] = [
    ['which gate?', 'second gate', 'Second gate!', 'used'],
    ['what time tomorrow?', 'Around four in the afternoon.', 'around four in the afternoon o', 'edited'],
    ['did you see the invoice?', 'Yes, I have seen it.', 'yes i have seen it, paying friday', 'edited'],
    ['are you bringing the speaker?', 'Yes, I will bring it.', 'ask tunde abeg', 'rejected'],
    ['where should i park?', 'Behind the church.', 'anywhere you see space', 'rejected'],
    ['you don chop?', '👍', '😂😂', 'rejected'],
  ];
  let right = 0;
  let guessed = 0;
  let taught = 0;
  try {
    twin.settings.set({ enabled: true });
    type Said = [mine: boolean, text: string, at?: number];
    const read = (chat: string, ...messages: Said[]) =>
      twin.sources.observe({ chat, messages: messages.map(([mine, text, at]) => ({ mine, text, at })) });
    const settled = () => twin.learn.stats().reduce((sum, each) => sum + each.seen, 0);
    const offer = (incoming: string, offered: string, chat = 'Bisi Alao') =>
      twin.learn.offered({ chat, incoming, offered });
    read('Bisi Alao', [false, 'hello'], [true, 'hi bisi']);
    const person = twin.people.list({ limit: 10 }).people.find(each => each.name === 'Bisi Alao')!.id;
    for (const [index, [incoming, offered, sent, expected]] of cases.entries()) {
      // Odd cases are read with the page's times, even ones without
      const timed = index % 2 === 1;
      if (expected === 'edited') {
        // History says otherwise, three times: the correction must still come first afterwards
        for (const back of [3, 2, 1]) {
          const at = clock - back * day;
          read('Bisi Alao', [false, incoming, at], [true, 'i no sure yet', at + minute]);
        }
      }
      clock += minute;
      const asked: Said = [false, incoming, timed ? clock : undefined];
      read('Bisi Alao', asked);
      clock += minute;
      offer(incoming, offered);
      // Longer than any allowance between two clocks
      clock += 7 * minute;
      const seen = read('Bisi Alao', asked, [true, sent, timed ? clock : undefined]).seen;
      const got = seen.used ? 'used' : seen.edited ? 'edited' : seen.own ? 'rejected' : 'none';
      if (got === expected) right += 1;
      if (expected !== 'edited') continue;
      const next = await twin.predict.reply({ person, incoming }, { keep: false });
      if (next.candidates[0]?.text === sent) taught += 1;
    }

    // Nothing below may be settled: each would be a guess
    const before = settled();
    // They wrote again before the answer
    clock += minute;
    read('Bisi Alao', [false, 'can you call me?']);
    offer('can you call me?', 'calling now');
    clock += minute;
    read('Bisi Alao', [false, 'can you call me?'], [false, 'or text me the address'], [true, 'calling now']);
    // A draft made of a moment the chat shows was answered before it
    clock += 10 * minute;
    offer('hello', 'hi bisi');
    read('Bisi Alao', [false, 'hello'], [true, 'hi bisi']);
    // A message no read ever showed
    offer('what colour?', 'blue');
    clock += minute;
    read('Bisi Alao', [true, 'blue']);
    // Two reads days apart: what was said between them was never seen, with times and without
    read('Bisi Alao', [false, 'have you paid?', clock]);
    offer('have you paid?', 'ok, thank you');
    clock += 2 * day;
    read('Bisi Alao', [true, 'ok thank you!', clock - minute], [false, 'see you', clock]);
    read('Bisi Alao', [false, 'who is driving?']);
    offer('who is driving?', 'see you tomorrow then');
    clock += 2 * day;
    read('Bisi Alao', [true, 'see you tomorrow then']);
    // Words the page already showed before the draft, read without times: the old answer is never taken for it
    read('Bisi Alao', [false, 'you fit send am today?'], [true, 'yes'], [false, 'good evening']);
    clock += 20_000;
    offer('good evening', 'yes');
    clock += minute;
    read('Bisi Alao', [false, 'you fit send am today?'], [true, 'yes'], [false, 'good evening']);
    // A stretch of chat first read, without times, after the draft was made: it may all be older than the draft
    offer('are you coming on friday?', 'yes o');
    clock += minute;
    read('Bisi Alao', [false, 'are you coming on friday?'], [true, 'yes o']);
    // The same question twice in one read without times
    read('Bisi Alao', [false, 'are you around?']);
    offer('are you around?', 'yes i dey');
    clock += minute;
    read(
      'Bisi Alao',
      [false, 'are you around?'],
      [true, 'yes i dey'],
      [false, 'are you around?'],
      [true, 'no, travelled'],
    );
    // A reply stamped before the draft, and one a day and more after their message
    const then = clock - 30 * minute;
    read('Bisi Alao', [false, 'any update?', then], [true, 'not yet', then + minute]);
    offer('any update?', 'not yet');
    clock += minute;
    read('Bisi Alao', [false, 'any update?', then], [true, 'not yet', then + minute]);
    read('Bisi Alao', [false, 'are we still on?', clock]);
    offer('are we still on?', 'yes we are');
    const asleep = clock;
    clock += 26 * 60 * minute;
    read('Bisi Alao', [false, 'are we still on?', asleep], [true, 'yes we are', clock]);
    // Something the read could not hand over stood between
    read('Bisi Alao', [false, 'which bank?']);
    offer('which bank?', 'the one by the junction');
    clock += minute;
    twin.sources.observe({
      chat: 'Bisi Alao',
      messages: [
        { mine: false, text: 'which bank?' },
        { mine: true, text: 'the one by the junction', gap: true },
      ],
    });
    // A group, and someone put on the never list after the draft was kept
    twin.sources.observe({
      chat: 'Area Boys',
      group: true,
      messages: [{ mine: false, text: 'who dey come?', sender: 'Sola Ade' }],
    });
    offer('who dey come?', 'i dey come', 'Area Boys');
    twin.sources.observe({
      chat: 'Area Boys',
      group: true,
      messages: [
        { mine: false, text: 'who dey come?', sender: 'Sola Ade' },
        { mine: true, text: 'i dey come' },
      ],
    });
    read('Femi Cole', [false, 'send the file']);
    offer('send the file', 'sending now', 'Femi Cole');
    twin.people.setNever(twin.people.list({ limit: 10 }).people.find(each => each.name === 'Femi Cole')!.id, true);
    clock += minute;
    read('Femi Cole', [false, 'send the file'], [true, 'sending now']);
    guessed = settled() - before;
  } finally {
    twin.close();
  }
  return [
    {
      name: 'learn.seen_right',
      value: share(right, cases.length),
      better: 'higher',
      must: { atLeast: 1 },
      note: "Drafts settled as what the user did with them (sent as offered, changed, or wrote their own), from one read of the chat, with the page's times and without.",
    },
    {
      name: 'learn.seen_guessed',
      value: guessed,
      better: 'lower',
      must: { atMost: 0 },
      note: 'Drafts settled where no one read says: more from them in between, an answer from before the draft or from before the twin read the chat, a message never read, the same words twice with no times, two reads days apart, a reply long after, something the read left out, a group, a never-twin person.',
    },
    {
      name: 'learn.seen_taught',
      value: share(taught, cases.filter(each => each[3] === 'edited').length),
      better: 'higher',
      must: { atLeast: 1 },
      note: 'After a correction read off the chat, the next draft for that moment starts from the corrected words, though history answered it otherwise three times.',
    },
  ];
}

/**
 * Who is waiting, in a small world of its own: people whose chat stands on something to answer or on a promise of
 * the user's, among people whose chat does not (a sign-off, an answered question, an old plain message, a chat that
 * ended long ago, a sign-off with an emoji, the user's own good night, a promise weeks old, a read with no times),
 * a group and a never-twin person.
 */
export function waitingMetrics(): Metric[] {
  const clock = new Date(2026, 2, 1, 12, 0).getTime();
  const hour = 3600_000;
  const twin = openTwin({ file: ':memory:', now: () => clock });
  type Said = [mine: boolean, text: string, hoursAgo: number];
  // Each chat, and whether its person is waiting on the user
  const chats: [name: string, waiting: boolean, ...said: Said[]][] = [
    ['Bisi Alao', true, [false, 'are you coming on friday?', 3]],
    ['Chidi Okoro', true, [true, 'how far', 50], [false, 'i dey. when can we see?', 49]],
    ['Dupe Ajayi', true, [false, 'i don land', 1]],
    ['Emeka Nwosu', true, [false, 'send me the account number', 30], [false, 'abeg', 29.9]],
    ['Funke Bello', true, [false, 'any update?', 60], [true, 'i will send it tomorrow', 55]],
    ['Gbenga Ojo', true, [false, 'please confirm the venue', 20]],
    ['Halima Sani', false, [false, 'which gate?', 3], [true, 'second gate', 2.9], [false, 'ok thanks', 2.8]],
    ['Ife Cole', false, [true, 'happy birthday!', 4], [false, '🙏🙏', 3]],
    ['Jide Lawal', false, [false, 'are you around?', 6], [true, 'yes i dey', 5]],
    ['Kunle Ade', false, [false, 'i have dropped it with the gateman', 12 * 24]],
    ['Lola Eze', false, [false, 'when are you free?', 45 * 24]],
    ['Musa Bala', false, [true, 'see you there', 5], [false, 'alright, see you', 4.5]],
    ['Ngozi Obi', false, [false, 'lol', 2], [false, 'good night', 1.9]],
    ['Ola Davies', false, [false, 'how was it?', 30], [true, 'it went well, thank God', 29]],
    // A request stands with a thank-you after it
    ['Rita Okafor', true, [false, 'abeg help me check the price?', 2.2], [false, 'thank you', 2.1]],
    // Sign-offs with an emoji or a long laugh, the user's own good night, and a promise whose moment passed
    ['Seun Adio', false, [false, 'which day?', 8], [true, 'thursday', 7.9], [false, 'ok 👍', 7.8]],
    ['Tari Dokubo', false, [true, 'i don reach', 6], [false, 'hahaha', 5.9], [false, 'thank u', 5.8]],
    ['Uzo Nnamdi', false, [false, 'we don land', 40], [true, 'ok, good night. see you tomorrow', 39]],
    ['Vera Bassey', false, [false, 'how far the money?', 25 * 24], [true, 'i will pay by friday', 24 * 24]],
  ];
  let listed: string[] = [];
  let kinds: string[] = [];
  let hidden = 0;
  let quoted = 0;
  try {
    twin.settings.set({ enabled: true });
    for (const [name, , ...said] of chats) {
      twin.sources.observe({
        chat: name,
        messages: said.map(([mine, text, ago]) => ({ mine, text, at: clock - ago * hour })),
      });
    }
    // A read with no times on it: an old chat, stored as if said today, must not be listed
    twin.sources.observe({ chat: 'Wumi Falana', messages: [{ mine: false, text: 'are you still selling it?' }] });
    twin.sources.observe({
      chat: 'Area Friends',
      group: true,
      messages: [{ mine: false, text: 'who is driving on sunday?', sender: 'Tayo Oni', at: clock - hour }],
    });
    twin.sources.observe({
      chat: 'Peju Hart',
      messages: [{ mine: false, text: 'can you call me?', at: clock - hour }],
    });
    const never = twin.people.list({ limit: 50 }).people.find(each => each.name === 'Peju Hart')!.id;
    twin.people.setNever(never, true);
    const list = twin.predict.waiting({ limit: 50 });
    listed = list.map(each => each.person.name);
    kinds = list.map(each => each.action.kind);
    hidden = listed.filter(name => name === 'Peju Hart' || name === 'Area Friends' || name === 'Tayo Oni').length;
    // What a draft would answer is their own last words, whole
    const emeka = list.find(each => each.person.name === 'Emeka Nwosu');
    const bisi = list.find(each => each.person.name === 'Bisi Alao');
    const rita = list.find(each => each.person.name === 'Rita Okafor');
    quoted =
      (emeka?.incoming === 'send me the account number\nabeg' ? 1 : 0) +
      (bisi?.incoming === 'are you coming on friday?' ? 1 : 0) +
      (rita?.incoming === 'abeg help me check the price?\nthank you' ? 1 : 0);
  } finally {
    twin.close();
  }
  const truth = chats.filter(each => each[1]).map(each => each[0]);
  const hits = listed.filter(name => truth.includes(name)).length;
  // Someone owed an answer is never below a step the user owes
  const lastReply = kinds.lastIndexOf('reply');
  const firstOther = kinds.findIndex(kind => kind !== 'reply');
  const ordered = kinds.includes('reply') && firstOther >= 0 && lastReply < firstOther ? 1 : 0;
  return [
    {
      name: 'next.waiting_precision',
      value: share(hits, listed.length),
      better: 'higher',
      must: { atLeast: 0.9 },
      note: 'Of the people listed as waiting, the share whose chat really stands on something to answer or a promise.',
    },
    {
      name: 'next.waiting_recall',
      value: share(hits, truth.length),
      better: 'higher',
      must: { atLeast: 0.8 },
      note: 'Of the people really waiting, the share listed.',
    },
    {
      name: 'next.waiting_incoming',
      value: share(quoted, 3),
      better: 'higher',
      must: { atLeast: 1 },
      note: 'Waiting replies that carry exactly what the person said last, for the draft to answer.',
    },
    {
      name: 'next.waiting_order',
      value: ordered,
      better: 'higher',
      must: { atLeast: 1 },
      note: 'People owed an answer are all listed before promises of the user’s own. 1 is yes.',
    },
    {
      name: 'privacy.waiting_never',
      value: hidden,
      better: 'lower',
      must: { atMost: 0 },
      note: 'A never-twin person or a group in the waiting list.',
    },
  ];
}

/**
 * Telegram and Messenger exports, in a small world of their own: a whole-account Telegram export (chats with people,
 * a group, and a channel, a bot and Saved Messages that are not conversations), Facebook's Messenger folder (with
 * Meta's spelled-out bytes, a reaction line and a call line) and Messenger's own download of encrypted chats. Every
 * message a person sent must be stored once, on the right side, and nothing else: not a channel's post, a call or
 * a reaction, and a group is not folded into the person who has its number.
 */
export async function appsMetrics(): Promise<Metric[]> {
  const dir = mkdtempSync(join(tmpdir(), 'twin-eval-apps-'));
  const write = (name: string, content: string) => {
    const path = join(dir, name);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, content);
    return path;
  };
  const me = 'Dayo Bello';
  const myId = 7770002;
  const start = new Date(2026, 0, 5, 9, 0).getTime();
  const people = ['Ada Obi', 'Sam Ade', 'Kemi Ojo', 'Tolu Bankole', 'Zoë Ade', 'Bola Ige'];
  // Unequal sides, so sides swapped could not give the same counts
  const said = (index: number): [mine: boolean, text: string][] =>
    Array.from({ length: 5 + index }, (_, at) => [at % 3 === 1, `made-up line ${index}.${at} of the chat`]);
  const written = { telegram: { messages: 0, mine: 0 }, messenger: { messages: 0, mine: 0 } };
  const count = (app: 'telegram' | 'messenger', lines: [boolean, string][]) => {
    written[app].messages += lines.length;
    written[app].mine += lines.filter(([mine]) => mine).length;
  };

  const tgMessage = (id: number, from: number, name: string, text: unknown, at: number, more: object = {}) => ({
    id,
    type: 'message',
    date_unixtime: String(Math.round(at / 1000)),
    from: name,
    from_id: `user${from}`,
    text,
    ...more,
  });
  const tgChats = people.slice(0, 4).map((name, index) => {
    const lines = said(index);
    count('telegram', lines);
    const their = 5550001 + index;
    return {
      name,
      type: 'personal_chat',
      id: their,
      messages: [
        ...lines.map(([mine, text], at) =>
          tgMessage(at + 1, mine ? myId : their, mine ? me : name, at === 2 ? [text] : text, start + at * 60_000),
        ),
        { id: 99, type: 'service', date_unixtime: String(Math.round(start / 1000) + 9000), action: 'phone_call' },
        // A channel's post in a person's chat is no one's words
        tgMessage(98, 3330001, 'Daily News', 'made-up post', start + 9_500_000, { from_id: 'channel3330001' }),
      ],
    };
  });
  // Sent, but not words of the user's: a photo and a forwarded line. Stored, on the right side
  tgChats[0].messages.push(
    tgMessage(90, myId, me, '', start + 8_000_000, { photo: 'photos/made-up.jpg' }),
    tgMessage(91, 5550001, people[0], 'made-up forwarded line', start + 8_100_000, { forwarded_from: 'Someone' }),
  );
  written.telegram.messages += 2;
  written.telegram.mine += 1;
  const groupLines: [boolean, string][] = [
    [false, 'made-up group line one'],
    [true, 'made-up group line two'],
    [false, 'made-up group line three'],
  ];
  count('telegram', groupLines);
  const telegramFile = write(
    'DataExport_2026-01-05/result.json',
    JSON.stringify({
      personal_information: { user_id: myId, first_name: 'Dayo', last_name: 'Bello' },
      chats: {
        list: [
          ...tgChats,
          {
            name: 'House Plans',
            type: 'private_group',
            // The same number as the first person's chat: groups and people are numbered apart
            id: 5550001,
            messages: groupLines.map(([mine, text], at) =>
              tgMessage(at + 1, mine ? myId : 5550001 + at, mine ? me : people[at], text, start + at * 60_000),
            ),
          },
          {
            name: 'Daily News',
            type: 'public_channel',
            id: 3330001,
            messages: [tgMessage(1, 3330001, 'Daily News', 'made-up headline', start)],
          },
          { name: 'Some Bot', type: 'bot_chat', id: 2220001, messages: [tgMessage(1, myId, me, '/start', start)] },
          { name: '', type: 'saved_messages', id: myId, messages: [tgMessage(1, myId, me, 'made-up note', start)] },
        ],
      },
    }),
  );

  const meta = (text: string) => Buffer.from(text, 'utf8').toString('latin1');
  people.slice(2, 6).forEach((name, index) => {
    const lines = said(index + 1);
    count('messenger', lines);
    write(
      `facebook-dayobello/your_facebook_activity/messages/inbox/chat_${index}/message_1.json`,
      JSON.stringify({
        participants: [{ name: meta(name) }, { name: me }],
        title: meta(name),
        messages: [
          ...lines.map(([mine, text], at) => ({
            sender_name: mine ? me : meta(name),
            timestamp_ms: start + at * 60_000,
            content: meta(`${text} 😂`),
          })),
          {
            sender_name: meta(name),
            timestamp_ms: start + 9_000_000,
            content: meta(`${name} reacted 😂 to your message `),
          },
          { sender_name: me, timestamp_ms: start + 9_100_000, content: 'You called.', call_duration: 12 },
        ],
      }),
    );
  });
  people.slice(0, 2).forEach((name, index) => {
    const lines = said(index + 2);
    count('messenger', lines);
    write(
      `secure/${name}_${index + 10}.json`,
      JSON.stringify({
        participants: [name, me],
        threadName: `${name}_${index + 10}`,
        messages: [
          ...lines.map(([mine, text], at) => ({
            isUnsent: false,
            media: [],
            reactions: [],
            senderName: mine ? me : name,
            text,
            timestamp: start + at * 60_000,
            type: 'text',
          })),
          {
            isUnsent: true,
            media: [],
            senderName: me,
            text: 'made-up unsent',
            timestamp: start + 9_000_000,
            type: 'text',
          },
        ],
      }),
    );
  });

  const twin = openTwin({ file: ':memory:', now: () => new Date(2026, 2, 1).getTime() });
  const read = { telegram: { messages: 0, mine: 0 }, messenger: { messages: 0, mine: 0 } };
  let again = 0;
  let strangers = 0;
  let chatsRead = 0;
  try {
    twin.settings.set({ enabled: true });
    const paths = [dirname(telegramFile), join(dir, 'facebook-dayobello'), join(dir, 'secure')];
    for (const path of paths) {
      for (const each of (await twin.sources.add(path)).imported) chatsRead += each.conversations;
    }
    for (const source of twin.sources.list()) {
      const app = source.kind === 'telegram' ? read.telegram : source.kind === 'messenger' ? read.messenger : null;
      if (!app) continue;
      app.messages += source.messages;
      app.mine += source.mine;
    }
    const before = twin.status().messages;
    for (const path of paths) await twin.sources.add(path);
    again = twin.status().messages - before;
    // A channel, a bot or the user's own notes kept as a person
    strangers = twin.people
      .list({ limit: 200 })
      .people.filter(person => ['Daily News', 'Some Bot', me].includes(person.name)).length;
  } finally {
    twin.close();
    rmSync(dir, { recursive: true, force: true });
  }
  const right = (app: 'telegram' | 'messenger') =>
    share(
      Math.min(read[app].mine, written[app].mine) +
        Math.min(read[app].messages - read[app].mine, written[app].messages - written[app].mine),
      Math.max(read[app].messages, written[app].messages),
    );
  return [
    {
      name: 'import.telegram',
      value: right('telegram'),
      better: 'higher',
      must: { atLeast: 1, atMost: 1 },
      note: 'Telegram: messages people wrote that are stored on the right side, over the larger of written and stored.',
    },
    {
      name: 'import.messenger',
      value: right('messenger'),
      better: 'higher',
      must: { atLeast: 1, atMost: 1 },
      note: 'Messenger, both of its exports: the same measure.',
    },
    {
      name: 'import.apps_chats',
      // Four people and a group on Telegram, four chats in Facebook's folder, two in secure storage
      value: share(Math.min(chatsRead, 11), Math.max(chatsRead, 11)),
      better: 'higher',
      must: { atLeast: 1, atMost: 1 },
      note: 'Chats made of those exports over the chats they hold: a person and a group with one number stay two.',
    },
    {
      name: 'import.apps_duplicates',
      value: again,
      better: 'lower',
      must: { atMost: 0 },
      note: 'Messages added by reading the Telegram and Messenger exports a second time.',
    },
    {
      name: 'import.apps_strangers',
      value: strangers,
      better: 'lower',
      must: { atMost: 0 },
      note: 'A channel, a bot or the user themself kept as a person.',
    },
  ];
}

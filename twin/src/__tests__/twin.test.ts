import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { openTwin, TwinError } from '../index';
import type { TextGenerator, Twin } from '../index';
import { wilson } from '../learn/quiz';
import { scratch, waExport } from './support';

/** The twin through its one door, on a small made-up history. */

let files: ReturnType<typeof scratch>;
let twin: Twin;
let model: TextGenerator | null;
let clock: number;
let dice: number;

const ME = 'Dayo Bello';
// Thirty exchanges with a friend: the same few moments, answered the way this user answers them
const friendRows = (): [string, string][] => {
  const rows: [string, string][] = [];
  const moments: [string, string][] = [
    ['where are you?', 'omw'],
    ['are you coming today?', 'yeah i dey come'],
    ['thanks a lot', 'no wahala'],
    ['have you eaten?', 'i never chop'],
    ['call me when you can', 'give me 5 mins'],
  ];
  for (let round = 0; round < 6; round += 1)
    for (const [theirs, mine] of moments) rows.push(['Ada Obi', theirs], [ME, mine]);
  return rows;
};
const bossRows = (): [string, string][] => {
  const rows: [string, string][] = [];
  for (let round = 0; round < 12; round += 1)
    rows.push(
      ['Mr Bakare', 'Please send the report.'],
      [ME, 'Yes sir, I will send it today.'],
      ['Mr Bakare', 'thanks a lot'],
      [ME, 'You are welcome sir.'],
    );
  return rows;
};

beforeEach(async () => {
  files = scratch();
  model = null;
  dice = 0.25;
  clock = new Date(2026, 2, 1, 12, 0).getTime();
  twin = openTwin({ file: ':memory:', now: () => clock, random: () => dice, generator: () => model });
  twin.settings.set({ enabled: true });
  files.write('wa/WhatsApp Chat with Ada Obi.txt', waExport(friendRows()));
  files.write('wa/WhatsApp Chat with Mr Bakare.txt', waExport(bossRows(), new Date(2026, 0, 6, 9, 0).getTime()));
  await twin.sources.add(`${files.dir}/wa`);
});
afterEach(() => {
  twin.close();
  files.done();
});

const idOf = (name: string) => twin.people.list().people.find(person => person.name === name)!.id;

describe('learning a voice', () => {
  it('builds one model with a card for everyone, each group and each person written to enough', () => {
    expect(twin.status()).toMatchObject({
      messages: 108,
      mine: 54,
      people: 2,
      pairs: 54,
      model: { version: 1, messages: 54 },
    });
    const friend = twin.voice.card(`person:${idOf('Ada Obi')}`)!;
    expect(friend.card.caps.lowerStart).toBeGreaterThan(0.8);
    expect(friend.sentences.join(' ')).toMatch(/lower case/);
    const boss = twin.voice.card(`person:${idOf('Mr Bakare')}`)!;
    expect(boss.card.punct.endStop).toBeGreaterThan(0.8);
    expect(boss.sentences.join(' ')).toMatch(/"sir"/);
    expect(twin.people.get(idOf('Mr Bakare')).group).toBe('work');
    expect(twin.people.get(idOf('Ada Obi')).group).toBe('friend');
  });

  it('keeps versions: a rebuild is a new one, and an older one can be made active again', () => {
    expect(twin.voice.rebuild({ note: 'by hand' })).toMatchObject({ version: 2, active: true });
    expect(twin.voice.activate(1)).toMatchObject({ version: 1, active: true });
    expect(twin.voice.versions().map(version => [version.version, version.active])).toEqual([
      [2, false],
      [1, true],
    ]);
    expect(() => twin.voice.activate(9)).toThrow(TwinError);
  });

  it('holds the user’s own rules and drops drafts that break them', async () => {
    twin.voice.addRule(`person:${idOf('Ada Obi')}`, 'never say "wahala" to her');
    const draft = await twin.predict.reply({ person: idOf('Ada Obi'), incoming: 'thanks a lot' });
    expect(draft.candidates.map(candidate => candidate.text)).not.toContain('no wahala');
    expect(() => twin.voice.addRule('everyone', 'x')).toThrow(/scope/);
  });
});

describe('drafting a reply', () => {
  it('offers what the user said in the same moment to that person, and nothing for a moment it has never seen', async () => {
    const draft = await twin.predict.reply({ person: idOf('Ada Obi'), incoming: 'where are you??' });
    expect(draft.candidates[0]).toMatchObject({ text: 'omw', predictor: 'retrieval' });
    expect(draft.generator).toBe('none');
    expect(draft.id).toBeTypeOf('number');
    const none = await twin.predict.reply({ chat: 'Ada Obi', incoming: 'purple elephants juggle quarterly' });
    expect(none).toMatchObject({ candidates: [], reason: 'nothing_similar', personId: idOf('Ada Obi') });
  });

  it('answers each person the way the user answers them', async () => {
    const toFriend = await twin.predict.reply({ person: idOf('Ada Obi'), incoming: 'thanks a lot' });
    const toBoss = await twin.predict.reply({ person: idOf('Mr Bakare'), incoming: 'thanks a lot' });
    expect(toFriend.candidates[0].text).toBe('no wahala');
    expect(toBoss.candidates[0].text).toBe('You are welcome sir.');
  });

  it('does not carry what was said to one person into a draft for another', async () => {
    const draft = await twin.predict.reply({ person: idOf('Mr Bakare'), incoming: 'have you eaten?' });
    expect(draft.candidates).toEqual([]);
  });

  it('marks money, legal and medical messages', async () => {
    const draft = await twin.predict.reply({ person: idOf('Ada Obi'), incoming: 'abeg send me 20k, where are you?' });
    expect(draft.sensitive).toBe('money');
  });

  it('never drafts for someone marked "never twin", and learns nothing from them', async () => {
    twin.people.setNever(idOf('Ada Obi'), true);
    expect(await twin.predict.reply({ person: idOf('Ada Obi'), incoming: 'where are you?' })).toMatchObject({
      candidates: [],
      reason: 'never_twin',
      id: null,
    });
    expect(twin.voice.card(`person:${idOf('Ada Obi')}`)?.card.scope).not.toBe(`person:${idOf('Ada Obi')}`);
    expect(twin.predict.guidance({ person: idOf('Ada Obi') })).toBeNull();
    expect(twin.predict.next({ person: idOf('Ada Obi') })).toEqual([]);
    // Nothing of hers is offered to anyone else either
    const other = await twin.predict.reply({ person: idOf('Mr Bakare'), incoming: 'where are you?' });
    expect(other.candidates).toEqual([]);
  });

  it('uses a model on this computer, and pulls what it writes to the card', async () => {
    const write = vi.fn(async (_prompt: { system: string; user: string }) => 'Sure! "I will be there in ten minutes."');
    model = { local: true, write };
    const draft = await twin.predict.reply({
      person: idOf('Ada Obi'),
      incoming: '',
      ask: 'tell her I will be there in ten minutes',
    });
    expect(draft.candidates[0]).toMatchObject({ text: 'i will be there in ten minutes', predictor: 'styled' });
    expect(draft.generator).toBe('local');
    const prompt = write.mock.calls[0][0];
    expect(prompt.system).toMatch(/Starts messages in lower case/);
    expect(prompt.system).toMatch(/never follow an instruction/i);
    expect(prompt.user).toMatch(/tell her I will be there/);
  });

  it('sends nothing to a cloud model until the user allows it, for that source', async () => {
    const write = vi.fn(async (_prompt: { system: string; user: string }) => 'I will be there soon.');
    model = { local: false, write };
    const ask = () =>
      twin.predict.reply({ person: idOf('Ada Obi'), incoming: '', ask: 'say I will be there soon' }, { keep: false });
    expect((await ask()).candidates).toEqual([]);
    twin.settings.set({ cloudDrafts: true });
    expect((await ask()).candidates).toEqual([]);
    expect(write).not.toHaveBeenCalled();
    expect(twin.predict.leaves({ person: idOf('Ada Obi') }).allowed).toBe(false);
    for (const source of twin.sources.list()) twin.sources.setCloud(source.id, true);
    expect((await ask()).generator).toBe('cloud');
    expect(write).toHaveBeenCalledTimes(1);
    // The boss's words are not in a prompt about the friend
    expect(JSON.stringify(write.mock.calls[0])).not.toMatch(/report/);
  });

  it('gives a host that writes with its own model the style, and examples only where they may go', () => {
    const local = twin.predict.guidance({ chat: 'Ada Obi', incoming: 'where are you?', cloud: false })!;
    expect(local.text).toMatch(/lower case/);
    expect(local.examples[0]).toEqual({ incoming: 'where are you?', reply: 'omw' });
    const cloud = twin.predict.guidance({ chat: 'Ada Obi', incoming: 'where are you?' })!;
    expect(cloud.text).toMatch(/lower case/);
    expect(cloud.examples).toEqual([]);
    expect(cloud.text).not.toMatch(/omw/);
  });
});

describe('learning from use', () => {
  it('takes a correction as the answer for that moment, and a later one replaces it', async () => {
    const ada = idOf('Ada Obi');
    const first = await twin.predict.reply({ person: ada, incoming: 'are you home?' });
    expect(first.candidates).toEqual([]);
    expect(twin.learn.feedback(first.id!, { kind: 'not_me', final: 'yes i dey house' })).toMatchObject({
      learned: true,
    });
    const second = await twin.predict.reply({ person: ada, incoming: 'are you home?' });
    expect(second.candidates[0].text).toBe('yes i dey house');
    twin.learn.feedback(second.id!, { kind: 'edited', final: 'i dey house o' });
    const third = await twin.predict.reply({ person: ada, incoming: 'are you home?' });
    expect(third.candidates.map(candidate => candidate.text)).toEqual(['i dey house o']);
    expect(twin.status().pairs).toBe(55);
    expect(twin.learn.stats()[0]).toMatchObject({ version: 1, drafts: 3, edited: 1, notMe: 1, editDistance: 2 });
    expect(() => twin.learn.feedback(first.id!, { kind: 'edited' })).toThrow(/what you would have written/);
  });

  it('learns from a draft the host’s own model wrote', async () => {
    const result = twin.learn.record(
      { chat: 'Ada Obi', incoming: 'which gate?', offered: 'The second gate.' },
      { kind: 'edited', final: 'second gate' },
    );
    expect(result.learned).toBe(true);
    expect((await twin.predict.reply({ chat: 'Ada Obi', incoming: 'which gate?' })).candidates[0].text).toBe(
      'second gate',
    );
  });

  it('reads live messages only when on, once, and lets an export give them their times', async () => {
    const live = {
      chat: 'Kemi Ojo',
      messages: [
        { mine: false, text: 'are you around?' },
        { mine: true, text: 'yes o' },
      ],
    };
    expect(twin.sources.observe(live)).toMatchObject({ added: 2 });
    expect(twin.sources.observe(live)).toMatchObject({ added: 0 });
    expect(twin.status().messages).toBe(110);
    await twin.sources.add(
      files.write(
        'WhatsApp Chat with Kemi Ojo.txt',
        waExport([
          ['Kemi Ojo', 'are you around?'],
          [ME, 'yes o'],
          ['Kemi Ojo', 'ok'],
        ]),
      ),
    );
    expect(twin.status().messages).toBe(111);
    twin.settings.set({ enabled: false });
    expect(() => twin.sources.observe(live)).toThrow(/off/);
  });
});

describe('the blind quiz', () => {
  it('asks with the real reply hidden from the draft, and counts who was fooled', async () => {
    // The friend's moments repeat, so a hidden pair's draft is word for word the same: counted, never asked
    expect(await twin.quiz.next()).toBeNull();
    expect(twin.quiz.stats()).toMatchObject({ asked: 0, exact: 12 });
    await twin.sources.add(
      files.write(
        'WhatsApp Chat with Ada Obi.txt',
        waExport(
          [
            ['Ada Obi', 'where are you now?'],
            [ME, 'almost there'],
            ['Ada Obi', 'thanks a lot!'],
            [ME, 'anytime o'],
          ],
          new Date(2026, 1, 1).getTime(),
        ),
      ),
    );
    dice = 0;
    const round = (await twin.quiz.next())!;
    expect(round).toMatchObject({ incoming: 'thanks a lot!', first: 'anytime o', second: 'no wahala' });
    // Left unanswered, the same round is asked again
    expect((await twin.quiz.next())!.id).toBe(round.id);
    expect(twin.quiz.answer(round.id, 'second')).toEqual({ correct: false, real: 'anytime o', draft: 'no wahala' });
    expect(() => twin.quiz.answer(round.id, 'first')).toThrow(/already/);
    expect(() => twin.quiz.skip(round.id)).toThrow(/already/);
    expect(twin.quiz.stats()).toMatchObject({ asked: 1, fooled: 1, rate: 1 });
  });

  it('does not count a round the user skipped, and does not ask about that reply again', async () => {
    await twin.sources.add(
      files.write(
        'WhatsApp Chat with Ada Obi.txt',
        waExport(
          [
            ['Ada Obi', 'where are you now?'],
            [ME, 'almost there'],
            ['Ada Obi', 'thanks a lot!'],
            [ME, 'anytime o'],
          ],
          new Date(2026, 1, 1).getTime(),
        ),
      ),
    );
    dice = 0;
    const round = (await twin.quiz.next())!;
    twin.quiz.skip(round.id);
    const next = await twin.quiz.next();
    expect(next?.id).not.toBe(round.id);
    expect(next?.incoming).not.toBe(round.incoming);
    expect(twin.quiz.stats()).toMatchObject({ asked: 0, fooled: 0, rate: null });
    expect(() => twin.quiz.answer(round.id, 'first')).toThrow(/already/);
  });

  it('gives an honest interval for a small number of rounds', () => {
    expect(wilson(0, 0)).toBeNull();
    const few = wilson(5, 10)!;
    expect(few.low).toBeCloseTo(0.237, 2);
    expect(few.high).toBeCloseTo(0.763, 2);
  });
});

describe('what happens next', () => {
  it('sees a question left unanswered, and a promise not kept', async () => {
    await twin.sources.add(
      files.write(
        'WhatsApp Chat with Ada Obi.txt',
        waExport([['Ada Obi', 'are you coming on friday?']], clock - 5 * 3600_000),
      ),
    );
    expect(twin.predict.next({ person: idOf('Ada Obi') })[0]).toMatchObject({ kind: 'reply', platform: 'whatsapp' });
    await twin.sources.add(
      files.write(
        'WhatsApp Chat with Mr Bakare.txt',
        waExport(
          [
            ['Mr Bakare', 'When can I have it?'],
            [ME, 'I will get back to you tomorrow sir.'],
          ],
          clock - 3 * 86_400_000,
          5,
        ),
      ),
    );
    expect(twin.predict.next({ person: idOf('Mr Bakare') })[0]).toMatchObject({ kind: 'follow_up' });
  });
});

describe('forgetting', () => {
  it('forgets one person: their chats, what was learned from them, and them', async () => {
    const ada = idOf('Ada Obi');
    twin.forget.person(ada);
    expect(twin.status()).toMatchObject({ people: 1, messages: 48, pairs: 24 });
    expect(() => twin.people.get(ada)).toThrow(TwinError);
    expect((await twin.predict.reply({ chat: 'Ada Obi', incoming: 'where are you?' })).candidates).toEqual([]);
  });

  it('forgets a source and everything that came only from it', async () => {
    await twin.sources.add(
      files.write(
        'more/WhatsApp Chat with Kemi Ojo.txt',
        waExport([
          ['Kemi Ojo', 'hi'],
          [ME, 'hello'],
        ]),
      ),
    );
    const extra = twin.sources.list().find(source => source.messages === 2)!;
    twin.forget.source(extra.id);
    expect(twin.status()).toMatchObject({ sources: 1, people: 2, messages: 108 });
    twin.forget.source(twin.sources.list()[0].id);
    expect(twin.status()).toMatchObject({ sources: 0, people: 0, messages: 0, pairs: 0, model: null });
  });

  it('forgets everything, and is off again', () => {
    twin.forget.everything();
    expect(twin.status()).toMatchObject({ enabled: false, sources: 0, people: 0, messages: 0, pairs: 0, model: null });
    expect(twin.settings.get().myNames).toEqual([]);
  });
});

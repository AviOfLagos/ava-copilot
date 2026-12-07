import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { openTwin, TwinError } from '../index';
import type { TextGenerator, Twin } from '../index';
import { wilson } from '../learn/quiz';
import { closes } from '../predict/closers';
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

describe('learning from what was really sent', () => {
  const minute = 60_000;
  type Said = [mine: boolean, text: string, at?: number];
  // A live chat with someone new. A read is the end of the chat as the page shows it: the message a draft answered
  // is in it again, with what the user sent after
  const read = (...messages: Said[]) =>
    twin.sources.observe({ chat: 'Kemi Ojo', messages: messages.map(([mine, text, at]) => ({ mine, text, at })) });
  const kemi = () => idOf('Kemi Ojo');
  const offer = (offered: string, incoming = 'which gate?') =>
    twin.learn.offered({ chat: 'Kemi Ojo', incoming, offered }).draftId;
  const none = { used: 0, edited: 0, own: 0 };
  const asked: Said = [false, 'which gate?'];

  beforeEach(() => {
    read([false, 'hello'], [true, 'hi kemi'], asked);
    clock += minute;
  });

  it('takes a draft sent as it was for one the user stood behind', () => {
    expect(offer('second gate')).not.toBeNull();
    clock += minute;
    expect(read(asked, [true, 'Second gate!'])).toMatchObject({ seen: { used: 1, edited: 0, own: 0 } });
    expect(twin.learn.stats()[0]).toMatchObject({ drafts: 1, used: 1, seen: 1 });
    // Read again: settled once
    expect(read(asked, [true, 'Second gate!']).seen).toEqual(none);
    expect(twin.learn.stats()[0]).toMatchObject({ used: 1, seen: 1 });
  });

  it('takes changed words for a correction, and learns them above history', async () => {
    // History says otherwise, three times over
    for (const day of [1, 2, 3]) {
      const at = clock - day * 24 * 60 * minute;
      read([false, 'which gate?', at], [true, 'the first one', at + minute]);
    }
    const before = await twin.predict.reply({ person: kemi(), incoming: 'which gate?' }, { keep: false });
    expect(before.candidates[0].text).toBe('the first one');
    offer('The second gate, by the bank.');
    clock += minute;
    expect(read(asked, [true, 'second gate, by the bank o']).seen).toEqual({ used: 0, edited: 1, own: 0 });
    expect(twin.learn.stats()[0]).toMatchObject({ edited: 1, seen: 1 });
    const again = await twin.predict.reply({ person: kemi(), incoming: 'which gate?' }, { keep: false });
    expect(again.candidates[0].text).toBe('second gate, by the bank o');
  });

  it('counts other words as a draft not used, without teaching them twice', () => {
    offer('The second gate.');
    const pairs = twin.status().pairs;
    clock += minute;
    expect(read(asked, [true, 'i dey come outside']).seen).toEqual({ used: 0, edited: 0, own: 1 });
    expect(twin.learn.stats()[0]).toMatchObject({ rejected: 1, seen: 1 });
    // The chat itself is where that answer is learned from: one pair, not two
    expect(twin.status().pairs).toBe(pairs + 1);
  });

  it('never guesses: more from them in between, a reply from before the draft, or a read that does not show it', () => {
    // They wrote again before the user answered: the answer is to that
    offer('second gate');
    clock += minute;
    expect(read(asked, [false, 'or should i wait outside?'], [true, 'second gate']).seen).toEqual(none);
    // A draft made of a moment already answered
    read([false, 'are you inside?'], [true, 'yes i dey inside']);
    clock += 10 * minute;
    offer('yes i dey inside', 'are you inside?');
    expect(read([false, 'are you inside?'], [true, 'yes i dey inside']).seen).toEqual(none);
    // A message no read ever showed
    offer('at five', 'what time?');
    clock += minute;
    expect(read([true, 'at five']).seen).toEqual(none);
    expect(twin.learn.stats()[0]).toMatchObject({ drafts: 3, used: 0, edited: 0, rejected: 0, seen: 0 });
  });

  it('never joins two reads: what was said between them was not seen', () => {
    // The page gives times here. Two days and many unread messages later, a read starts on the user's words
    read([false, 'where do i park?', clock]);
    offer('Ok, thank you', 'where do i park?');
    clock += 2 * 24 * 60 * minute;
    expect(read([true, 'ok thank you!', clock - minute], [false, 'see you', clock]).seen).toEqual(none);
    // The same without times
    read([false, 'who is driving?']);
    offer('see you tomorrow then', 'who is driving?');
    clock += 2 * 24 * 60 * minute;
    expect(read([true, 'see you tomorrow then']).seen).toEqual(none);
    expect(twin.learn.stats()[0]).toMatchObject({ used: 0, edited: 0, rejected: 0, seen: 0 });
  });

  it('never takes words the page showed before the draft, with or without times', () => {
    // No times: everything in the first read was stored at one moment, the draft seconds later
    read([false, 'you fit send am today?'], [true, 'yes'], [false, 'hello']);
    clock += 20_000;
    offer('hi kemi', 'hello');
    clock += minute;
    // The read after shows the old "hello" and its old answer, then the new one and what the user really sent:
    // said twice with no times, which one the draft answered cannot be told, and the old answer is never taken
    expect(
      read([false, 'hello'], [true, 'hi kemi'], asked, [false, 'hello'], [true, 'sorry, i was in a meeting']).seen,
    ).toEqual(none);
    // A stretch of chat first read after the draft was made may all be older than the draft
    offer('yes o', 'are you coming on friday?');
    clock += minute;
    expect(read([false, 'are you coming on friday?'], [true, 'yes o']).seen).toEqual(none);
    // With times: a reply stamped before the draft is not an answer to it
    const then = clock - 30 * minute;
    read([false, 'any update?', then], [true, 'not yet', then + minute]);
    offer('not yet', 'any update?');
    clock += minute;
    expect(read([false, 'any update?', then], [true, 'not yet', then + minute]).seen).toEqual(none);
    // And one that came a day and more after their message is a new start
    read([false, 'are we still on?', clock]);
    offer('yes we are', 'are we still on?');
    const asleep = clock;
    clock += 26 * 60 * minute;
    expect(read([false, 'are we still on?', asleep], [true, 'yes we are', clock]).seen).toEqual(none);
  });

  it('never settles across something the read could not hand over', () => {
    offer('second gate');
    clock += minute;
    // A voice note stood between their question and the answer: whose it was is not known
    const result = twin.sources.observe({
      chat: 'Kemi Ojo',
      messages: [
        { mine: false, text: 'which gate?' },
        { mine: true, text: 'second gate', gap: true },
      ],
    });
    expect(result.seen).toEqual(none);
  });

  it('tells a bare emoji from another, and settles nothing for someone since put on the never list', () => {
    offer('👍');
    clock += minute;
    expect(read(asked, [true, '😂😂']).seen).toEqual({ used: 0, edited: 0, own: 1 });
    read([false, 'you dey come?']);
    offer('yes o', 'you dey come?');
    twin.people.setNever(kemi(), true);
    clock += minute;
    expect(read([false, 'you dey come?'], [true, 'yes o']).seen).toEqual(none);
  });

  it('keeps one open draft for the same words, and a told answer settles it', () => {
    const first = offer('second gate');
    expect(offer('second gate')).toBe(first);
    expect(offer('the second one')).not.toBe(first);
    const told = twin.learn.record(
      { chat: 'Kemi Ojo', incoming: 'which gate?', offered: 'second gate' },
      { kind: 'used', final: 'second gate' },
    );
    expect(told.draftId).toBe(first);
    clock += minute;
    // The user said what became of that moment: the read settles nothing more for it
    expect(read(asked, [true, 'second gate']).seen).toEqual(none);
    expect(twin.learn.stats()[0]).toMatchObject({ drafts: 2, used: 1, seen: 0 });
  });

  it('compares only the latest draft of a moment, and a draft offered again waits from then', () => {
    offer('The second gate.');
    clock += minute;
    offer('second gate o');
    clock += minute;
    expect(read(asked, [true, 'second gate o']).seen).toEqual({ used: 1, edited: 0, own: 0 });
    expect(twin.learn.stats()[0]).toMatchObject({ drafts: 2, used: 1, edited: 0, rejected: 0, seen: 1 });
    // Offered on Monday and not answered; asked and offered again on Thursday, and answered then
    read([false, 'are you coming?', clock]);
    const monday = offer('yes, on my way', 'are you coming?');
    clock += 3 * 24 * 60 * minute;
    read([false, 'are you coming?', clock]);
    expect(offer('yes, on my way', 'are you coming?')).toBe(monday);
    clock += minute;
    expect(read([false, 'are you coming?', clock - minute], [true, 'yes, on my way', clock]).seen).toEqual({
      used: 1,
      edited: 0,
      own: 0,
    });
    // A first draft offered again after a second is the latest again
    read([false, 'which bus?']);
    clock += minute;
    const first = offer('the blue one', 'which bus?');
    clock += minute;
    offer('Take the one by the bank.', 'which bus?');
    clock += minute;
    expect(offer('the blue one', 'which bus?')).toBe(first);
    clock += minute;
    expect(read([false, 'which bus?'], [true, 'the blue one']).seen).toEqual({ used: 1, edited: 0, own: 0 });
  });

  it('settles a draft from an export too, and lets an old draft lapse', async () => {
    offer('second gate');
    clock += 15 * 24 * 60 * minute;
    expect(read(asked, [true, 'second gate']).seen).toEqual(none);
    read([false, 'which side?']);
    clock += minute;
    offer('left side', 'which side?');
    clock += minute;
    const at = new Date(clock);
    await twin.sources.add(
      files.write(
        'WhatsApp Chat with Kemi Ojo.txt',
        waExport(
          [
            ['Kemi Ojo', 'which side?'],
            [ME, 'left side'],
          ],
          new Date(at.getFullYear(), at.getMonth(), at.getDate(), at.getHours(), at.getMinutes()).getTime(),
          1,
        ),
      ),
    );
    expect(twin.learn.stats().reduce((sum, each) => sum + each.used, 0)).toBe(1);
    expect(twin.learn.stats().reduce((sum, each) => sum + each.seen, 0)).toBe(1);
  });

  it('forgets what a read taught when the source it was read from is removed', async () => {
    offer('The second gate, by the bank.');
    clock += minute;
    expect(read(asked, [true, 'second gate, by the bank o']).seen.edited).toBe(1);
    // The same person is also in an export, so they are still known when the live source goes
    await twin.sources.add(
      files.write(
        'WhatsApp Chat with Kemi Ojo.txt',
        waExport(
          [
            ['Kemi Ojo', 'good morning'],
            [ME, 'morning o'],
          ],
          new Date(2026, 0, 5).getTime(),
        ),
      ),
    );
    const live = twin.sources.list().find(source => source.kind === 'whatsapp_live')!;
    twin.sources.remove(live.id);
    const after = await twin.predict.reply({ person: kemi(), incoming: 'which gate?' }, { keep: false });
    expect(after.candidates.map(candidate => candidate.text)).not.toContain('second gate, by the bank o');
    // How the draft fared is still counted
    expect(twin.learn.stats().reduce((sum, each) => sum + each.edited, 0)).toBe(1);
  });

  it('keeps nothing for someone on the never list, a group, or a chat with no one behind it', () => {
    twin.people.setNever(kemi(), true);
    expect(offer('second gate')).toBeNull();
    expect(twin.learn.offered({ chat: 'No Such Chat', incoming: 'hello', offered: 'hi' }).draftId).toBeNull();
    expect(twin.learn.offered({ chat: 'Ada Obi', incoming: '', offered: 'hi' }).draftId).toBeNull();
  });

  it('keeps a group apart from a person who shows the same name', () => {
    const before = twin.status().pairs;
    const result = twin.sources.observe({
      chat: 'Kemi Ojo',
      group: true,
      messages: [
        { mine: false, text: 'who is bringing drinks?', sender: 'Tobi Ade' },
        { mine: true, text: 'i go bring am' },
      ],
    });
    expect(result).toMatchObject({ added: 2, personId: null, seen: none });
    // The person's own chat is still theirs, and the group taught nothing as a reply to them
    expect(twin.status().pairs).toBe(before);
    expect(twin.people.get(kemi()).mine).toBe(1);
    // And the person's chat is still read as theirs afterwards
    expect(read(asked, [true, 'second gate']).personId).toBe(kemi());
  });

  it('keeps a chat a group once it was seen to be one, when a later read shows one speaker', () => {
    const group = { mine: false, text: 'who is driving?', sender: 'Tobi Ade' };
    twin.sources.observe({ chat: 'Choir Friends', group: true, messages: [group, { mine: true, text: 'me' }] });
    const pairs = twin.status().pairs;
    const later = twin.sources.observe({
      chat: 'Choir Friends',
      messages: [
        { mine: false, text: 'are you close?' },
        { mine: true, text: 'two minutes' },
      ],
    });
    expect(later.personId).toBeNull();
    expect(twin.status().pairs).toBe(pairs);
    expect(
      twin.learn.offered({ chat: 'Choir Friends', incoming: 'are you close?', offered: 'yes' }).draftId,
    ).toBeNull();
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

  it('knows last words that ask for nothing', () => {
    for (const text of [
      'ok thanks',
      'Ok 👍',
      'thanks 🙏',
      'hahaha',
      'lolol',
      'thank u',
      'Thank you very much!',
      'ok then',
      '🙏🙏',
      'good night, see you soon',
      'have a great weekend',
    ]) {
      expect(closes(text), text).toBe(true);
    }
    for (const text of [
      'ok?',
      '❓',
      'ok ？',
      'ok so when are you coming',
      'thanks, send me the address',
      'i don land',
      'no light here since morning',
    ]) {
      expect(closes(text), text).toBe(false);
    }
  });

  it('lists who is waiting across everyone, people owed an answer first, with what they said', async () => {
    const hour = 3600_000;
    const live = (chat: string, ...messages: [mine: boolean, text: string, ago: number][]) =>
      twin.sources.observe({
        chat,
        messages: messages.map(([mine, text, ago]) => ({ mine, text, at: clock - ago * hour })),
      });
    // The chats in the exports ended weeks ago: no one is waiting
    expect(twin.predict.waiting()).toEqual([]);
    live('Ada Obi', [false, 'i saw your sister today', 5.1], [false, 'are you coming on friday?', 5]);
    live('Tobi Ade', [false, 'i don send the money', 2]);
    await twin.sources.add(
      files.write(
        'WhatsApp Chat with Mr Bakare.txt',
        waExport(
          [
            ['Mr Bakare', 'When can I have it?'],
            [ME, 'I will get back to you tomorrow sir.'],
          ],
          clock - 3 * 24 * hour,
          5,
        ),
      ),
    );
    // A request still stands with a thank-you after it
    live('Dupe Ajayi', [false, 'can you send me the account number?', 1.1], [false, 'thanks', 1]);
    // Not waiting: a goodbye in two messages, a remark with a laugh after it
    live('Gbenga Ojo', [true, 'safe journey', 4], [false, 'have a great weekend', 3.9], [false, 'bye', 3.8]);
    live('Halima Sani', [false, 'the man came with a ladder', 3], [false, 'hahaha', 2.9]);
    // Not waiting: a sign-off, a bare emoji, a chat the user answered, a plain message from long ago
    live('Kemi Ojo', [false, 'which gate?', 3], [true, 'second gate', 2.9], [false, 'ok thanks 👍', 2.8]);
    live('Sola Ade', [true, 'happy birthday!', 4], [false, '🙏🙏', 3]);
    live('Bola Ige', [false, 'are you around?', 6], [true, 'yes i dey', 5]);
    live('Uche Eze', [false, 'i have dropped it with the gateman', 12 * 24]);
    // Nor: the user's own sign-off, a promise whose moment passed, and a chat read with no times on it (an old
    // chat would be stored as said today)
    live('Wale Okon', [false, 'we don reach house', 30], [true, 'good night, see you soon', 29]);
    live('Yemi Lawal', [false, 'any update?', 21 * 24], [true, 'i will send it tomorrow', 20 * 24]);
    twin.sources.observe({ chat: 'Zainab Musa', messages: [{ mine: false, text: 'when are you coming?' }] });
    // Never in it: a group, and someone the user never writes as themselves to
    twin.sources.observe({
      chat: 'Choir Friends',
      group: true,
      messages: [{ mine: false, text: 'who is driving on sunday?', sender: 'Tobi Ade', at: clock - hour }],
    });
    live('Femi Cole', [false, 'can you call me?', 1]);
    twin.people.setNever(idOf('Femi Cole'), true);

    const list = twin.predict.waiting();
    // A fresh question comes before a promise three days old, whatever their scores
    expect(list.map(each => [each.person.name, each.action.kind])).toEqual([
      ['Ada Obi', 'reply'],
      ['Dupe Ajayi', 'reply'],
      ['Tobi Ade', 'reply'],
      ['Mr Bakare', 'follow_up'],
    ]);
    expect(list[1].incoming).toBe('can you send me the account number?\nthanks');
    expect(list[0]).toMatchObject({
      incoming: 'i saw your sister today\nare you coming on friday?',
      at: clock - 5 * hour,
      readAt: clock,
    });
    // A promise has nothing of theirs to answer; its chat is as fresh as the export that showed it
    expect(list[3]).toMatchObject({ incoming: '' });
    expect(list[3].readAt).toBeLessThan(clock - 2 * 24 * hour);
    expect(twin.predict.waiting({ limit: 1 })).toHaveLength(1);
    // Answered: gone from the list
    live('Ada Obi', [true, 'yes o, i go show', 0.1]);
    expect(twin.predict.waiting().map(each => each.person.name)).toEqual(['Dupe Ajayi', 'Tobi Ade', 'Mr Bakare']);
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

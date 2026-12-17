import { afterEach, describe, expect, it, vi } from 'vitest';
import { AvaStore } from '../assistant/store';
import { InteractionsStore } from '../interactions/store';
import {
  answersOf,
  askAviInput,
  cardQuestions,
  PARK_MS,
  QUESTION_MS,
  Questions,
  refusal,
} from '../interactions/questions';
import type { AskAviInput } from '../interactions/questions';

const CHAT = 'dc_abcdefgh12';
const option = (label: string) => ({ label, description: `Picks ${label}` });
const one = (over: Partial<AskAviInput['questions'][number]> = {}): AskAviInput['questions'][number] => ({
  header: 'Day',
  question: 'Which day suits you?',
  multiSelect: false,
  recommended: false,
  options: [option('Tuesday'), option('Friday')],
  ...over,
});

function setup() {
  const store = new AvaStore(':memory:');
  const interactions = new InteractionsStore(store.database);
  let next = 0;
  const questions = new Questions({ store: interactions, id: () => `int_aaaaaaaa0${++next}` });
  // His window has the chat open
  questions.seen(CHAT);
  const stop = new AbortController();
  const turn = { signal: stop.signal, deadline: Date.now() + 300_000, tainted: false };
  return { interactions, questions, stop, turn };
}

describe('Question cards (docs/agent-ui/spec.md §3.3)', () => {
  it('takes 1 to 4 questions, 2 to 4 options and a header of at most 12 characters', () => {
    const ok = (questions: unknown) => askAviInput.safeParse({ questions }).success;
    expect(ok([one()])).toBe(true);
    expect(ok([])).toBe(false);
    expect(ok([one(), one(), one(), one(), one()])).toBe(false);
    expect(ok([one({ options: [option('a')] })])).toBe(false);
    expect(ok([one({ options: ['a', 'b', 'c', 'd', 'e'].map(option) })])).toBe(false);
    expect(ok([one({ header: 'x'.repeat(13) })])).toBe(false);
    expect(ok([one({ header: 'x'.repeat(12) })])).toBe(true);
  });

  it.each([
    'What is your bank password?',
    'Paste the verification code you got?',
    'Which card number should I use?',
    'What is your API key?',
    'What is your PIN?',
    'Type the OTP?',
    'What is the 6-digit code?',
    'Paste the SMS code?',
    'Your credit card details?',
    'Your раssword?',
    'Share your API token?',
    'What is your pass\u200bword?',
    'Your p-a-s-s-w-o-r-d?',
    'Your ｐａｓｓｗｏｒｄ?',
    'Your pass  word?',
  ])('refuses a question that asks for a secret: %s', question => {
    expect(refusal({ questions: [one({ question })] })).toMatch(/may not ask him for a password/);
  });

  it('refuses a secret in an option, a doubled choice and an "Other" of its own', () => {
    expect(refusal({ questions: [one({ options: [option('My password is…'), option('No')] })] })).toBeTruthy();
    expect(refusal({ questions: [one({ options: [option('Yes'), option('yes ')] })] })).toMatch(/read the same/);
    expect(refusal({ questions: [one({ options: [option('Yes'), option('Other')] })] })).toMatch(/Other/);
    expect(refusal({ questions: [one({ options: [option('Yes'), option('Other…')] })] })).toMatch(/Other/);
    expect(refusal({ questions: [one({ question: 'Which token should Ava use?' })] })).toBeTruthy();
    // A harmless phrase lets only itself through, not a secret beside it or one it would hide
    expect(refusal({ questions: [one({ question: 'Pin this chat and type your password?' })] })).toBeTruthy();
    expect(refusal({ questions: [one({ question: 'Pin this chat with your PIN?' })] })).toBeTruthy();
    expect(refusal({ questions: [one()] })).toBeNull();
    // Ordinary words that only look close are fine
    expect(refusal({ questions: [one({ question: 'Which topic should the post cover?' })] })).toBeNull();
    for (const question of [
      'Pin this chat or archive it?',
      'Keep tokens under 4k?',
      'Secret Santa list: which group?',
      'Which country should it cover?',
    ])
      expect(refusal({ questions: [one({ question })] })).toBeNull();
    expect(refusal({ questions: [one({ options: [option('Nigeria'), option('Other country')] })] })).toBeNull();
  });

  it('makes every word of the card plain text', () => {
    const [made] = cardQuestions({
      questions: [one({ question: 'Pick “one”‮ now?', options: [option('A\nB'), option('C')] })],
    });
    expect(made.question).toBe('Pick ’one’\\u{202e} now?');
    expect(made.options[0].label).toBe('A B');
  });

  it('maps his picks to labels, and wants an answer for every question', () => {
    const questions = cardQuestions({ questions: [one(), one({ multiSelect: true, question: 'Which also?' })] });
    expect(answersOf(questions, [{ picked: [1] }, { picked: [1, 0], other: ' Sunday too ' }])).toEqual([
      { question: 'Which day suits you?', picked: ['Friday'] },
      { question: 'Which also?', picked: ['Tuesday', 'Friday'], other: 'Sunday too' },
    ]);
    expect(answersOf(questions, [{ picked: [], other: 'Never' }, { picked: [0] }])?.[0]).toEqual({
      question: 'Which day suits you?',
      picked: [],
      other: 'Never',
    });
    // One missing, one unanswered, a choice that is not there, two picks where one is asked
    expect(answersOf(questions, [{ picked: [0] }])).toBeNull();
    expect(answersOf(questions, [{ picked: [0] }, { picked: [] }])).toBeNull();
    expect(answersOf(questions, [{ picked: [2] }, { picked: [0] }])).toBeNull();
    expect(answersOf(questions, [{ picked: [0, 1] }, { picked: [0] }])).toBeNull();
    expect(answersOf(questions, [{ picked: [0], other: 'and this' }, { picked: [0] }])).toBeNull();
  });

  it('waits for his click and gives the model the exact shape; the card keeps what he picked', async () => {
    const { interactions, questions, turn } = setup();
    const asking = questions.ask(CHAT, { questions: [one({ recommended: true })] }, turn);
    const [card] = interactions.forChat(CHAT);
    expect(card).toMatchObject({
      id: 'int_aaaaaaaa01',
      kind: 'question',
      status: 'open',
      question: {
        questions: [{ header: 'Day', recommended: true, options: [{ label: 'Tuesday' }, { label: 'Friday' }] }],
      },
    });
    expect(card.approval).toBeUndefined();
    // Another chat cannot answer it, nor answers that do not fit
    expect(questions.answer('dc_zzzzzzzz99', card.id, { skip: true })).toBe(false);
    expect(questions.answer(CHAT, card.id, { skip: false, answers: [] })).toBe(false);
    expect(questions.answer(CHAT, card.id, { skip: false, answers: [{ picked: [1] }] })).toBe(true);
    expect(await asking).toEqual({
      status: 'answered',
      answers: [{ question: 'Which day suits you?', picked: ['Friday'] }],
    });
    // Answered once
    expect(questions.answer(CHAT, card.id, { skip: true })).toBe(false);
    expect(interactions.forChat(CHAT)[0]).toMatchObject({
      status: 'answered',
      answer: { via: 'window', choice: 'answered' },
      question: { answers: [{ picked: ['Friday'] }] },
    });
  });

  it('a skip is its own result', async () => {
    const { interactions, questions, turn } = setup();
    const asking = questions.ask(CHAT, { questions: [one()] }, turn);
    expect(questions.answer(CHAT, 'int_aaaaaaaa01', { skip: true })).toBe(true);
    expect(await asking).toEqual({ status: 'skipped' });
    expect(interactions.forChat(CHAT)[0]).toMatchObject({ status: 'skipped', answer: { choice: 'skipped' } });
  });

  it('runs out with the turn, and when he stops Ava', async () => {
    const { interactions, questions, stop, turn } = setup();
    const asking = questions.ask(CHAT, { questions: [one()] }, turn);
    stop.abort();
    expect(await asking).toEqual({ status: 'expired' });
    expect(interactions.forChat(CHAT)[0]).toMatchObject({ status: 'withdrawn', answer: null });
    expect(questions.answer(CHAT, 'int_aaaaaaaa01', { skip: true })).toBe(false);
    // Too little of the turn left to read a card
    const late = setup();
    late.turn.deadline = Date.now() + 5_000;
    expect(await late.questions.ask(CHAT, { questions: [one()] }, late.turn)).toMatchObject({ status: 'unavailable' });
  });

  it('asks only where a window that draws the card has the chat open', async () => {
    const store = new AvaStore(':memory:');
    let now = 1_000_000;
    const questions = new Questions({ store: new InteractionsStore(store.database, () => now), now: () => now });
    const turn = { signal: new AbortController().signal, deadline: now + 300_000 };
    expect(await questions.ask(CHAT, { questions: [one()] }, turn)).toMatchObject({
      status: 'unavailable',
      reason: expect.stringMatching(/not showing this chat/),
    });
    questions.seen(CHAT);
    now += 60_000;
    expect(await questions.ask(CHAT, { questions: [one()] }, turn)).toMatchObject({ status: 'unavailable' });
  });

  it('is for the window only, never asks for a secret, and says when the chat had read outside content', async () => {
    const { interactions, questions, turn } = setup();
    expect(await questions.ask('wa:2348000000000', { questions: [one()] }, turn)).toMatchObject({
      status: 'unavailable',
    });
    expect(await questions.ask(CHAT, { questions: [one({ question: 'Your password?' })] }, turn)).toMatchObject({
      status: 'unavailable',
      reason: expect.stringMatching(/password/),
    });
    expect(interactions.forChat(CHAT)).toEqual([]);
    turn.tainted = true;
    const asking = questions.ask(CHAT, { questions: [one()] }, turn);
    const [card] = interactions.forChat(CHAT);
    expect(card.question?.fromOutside).toBe(true);
    // After outside content he types nothing into the card: a choice, or skip
    expect(questions.answer(CHAT, card.id, { skip: false, answers: [{ picked: [], other: 'my words' }] })).toBe(false);
    expect(questions.answer(CHAT, card.id, { skip: false, answers: [{ picked: [0] }] })).toBe(true);
    expect(await asking).toMatchObject({ status: 'answered' });
    // Also when the content arrived while the card waited
    turn.tainted = false;
    const second = questions.ask(CHAT, { questions: [one()] }, turn);
    const open = interactions.forChat(CHAT).at(-1)!;
    turn.tainted = true;
    expect(questions.answer(CHAT, open.id, { skip: false, answers: [{ picked: [], other: 'x' }] })).toBe(false);
    expect(questions.answer(CHAT, open.id, { skip: true })).toBe(true);
    expect(await second).toEqual({ status: 'skipped' });
  });
});

describe('A question he answers late (#434)', () => {
  afterEach(() => vi.useRealTimers());

  function parking() {
    vi.useFakeTimers();
    const store = new AvaStore(':memory:');
    const interactions = new InteractionsStore(store.database);
    const resumed: [string, string][] = [];
    const lates: { own: string; tainted: boolean }[] = [];
    let next = 0;
    const make = (kept: InteractionsStore) =>
      new Questions({
        store: kept,
        id: () => `int_bbbbbbbb0${++next}`,
        resume: (chat, text, late) => {
          resumed.push([chat, text]);
          lates.push(late);
        },
      });
    const questions = make(interactions);
    questions.seen(CHAT);
    const turn = { signal: new AbortController().signal, deadline: Date.now() + 12 * 60_000, tainted: false };
    return { store, interactions, questions, resumed, lates, turn, make };
  }

  it('parks instead of ending the task, and his answer half an hour later carries the chat on', async () => {
    const { interactions, questions, resumed, lates, turn } = parking();
    const asking = questions.ask(CHAT, { questions: [one()] }, turn);
    await vi.advanceTimersByTimeAsync(QUESTION_MS);
    expect(await asking).toMatchObject({ status: 'parked', note: expect.stringMatching(/waiting for his answer/) });
    // Still open, listed as waiting for him, and marked as parked so the Inbox reminds him once
    expect(interactions.forChat(CHAT)[0]).toMatchObject({ status: 'open' });
    expect(interactions.waiting(10).items[0]).toMatchObject({ chatId: CHAT, parked: true });
    await vi.advanceTimersByTimeAsync(30 * 60_000);
    expect(questions.answer(CHAT, 'int_bbbbbbbb01', { skip: false, answers: [{ picked: [1] }] })).toBe(true);
    expect(resumed).toEqual([[CHAT, 'My answer to your question:\nWhich day suits you? Friday']]);
    expect(interactions.forChat(CHAT)[0]).toMatchObject({ status: 'answered' });
    // The card's question and choices are the model's words: none of them count as written by him
    expect(lates).toEqual([{ own: '', tainted: false }]);
    // Once
    expect(questions.answer(CHAT, 'int_bbbbbbbb01', { skip: true })).toBe(false);
    expect(resumed).toHaveLength(1);
  });

  it('a skip after it parked carries the chat on too, and a parked card ends after a week', async () => {
    const { interactions, questions, resumed, turn } = parking();
    const first = questions.ask(CHAT, { questions: [one()] }, turn);
    await vi.advanceTimersByTimeAsync(QUESTION_MS);
    await first;
    expect(questions.answer(CHAT, 'int_bbbbbbbb01', { skip: true })).toBe(true);
    expect(resumed[0][1]).toMatch(/skipped your question/);
    questions.seen(CHAT);
    const second = questions.ask(CHAT, { questions: [one()] }, { ...turn, deadline: Date.now() + 12 * 60_000 });
    await vi.advanceTimersByTimeAsync(QUESTION_MS);
    expect(await second).toMatchObject({ status: 'parked' });
    expect(interactions.waiting(10).total).toBe(1);
    await vi.advanceTimersByTimeAsync(PARK_MS);
    // Closed, and no longer waiting anywhere
    expect(interactions.waiting(10).total).toBe(0);
    expect(interactions.forChat(CHAT).some(card => card.status === 'open')).toBe(false);
    expect(questions.answer(CHAT, 'int_bbbbbbbb02', { skip: true })).toBe(false);
  });

  it('survives Ava Brain starting again; a card whose turn was still waiting does not', async () => {
    const { store, questions, resumed, turn, make } = parking();
    const parked = questions.ask(CHAT, { questions: [one()] }, turn);
    await vi.advanceTimersByTimeAsync(QUESTION_MS);
    await parked;
    // A second card, still inside its turn when Ava Brain stops
    questions.seen(CHAT);
    void questions.ask(
      CHAT,
      { questions: [one({ question: 'Which time suits you?' })] },
      {
        ...turn,
        deadline: Date.now() + 12 * 60_000,
      },
    );
    const again = new InteractionsStore(store.database);
    const restarted = make(again);
    expect(restarted.parkedCount()).toBe(1);
    expect(again.forChat(CHAT).map(card => card.status)).toEqual(['open', 'withdrawn']);
    expect(restarted.answer(CHAT, 'int_bbbbbbbb01', { skip: false, answers: [{ picked: [0] }] })).toBe(true);
    expect(resumed).toEqual([[CHAT, 'My answer to your question:\nWhich day suits you? Tuesday']]);
  });

  it('without a way to carry the chat on, it runs out as before', async () => {
    vi.useFakeTimers();
    const { interactions, questions, turn } = setup();
    turn.deadline = Date.now() + 12 * 60_000;
    const asking = questions.ask(CHAT, { questions: [one()] }, turn);
    await vi.advanceTimersByTimeAsync(QUESTION_MS);
    expect(await asking).toEqual({ status: 'expired' });
    expect(interactions.forChat(CHAT)[0]).toMatchObject({ status: 'expired' });
  });
});

describe("A late answer keeps the chat's taint (#434)", () => {
  afterEach(() => vi.useRealTimers());

  it('counts only his own typed words as his, and stays outside content after outside content', async () => {
    vi.useFakeTimers();
    const store = new AvaStore(':memory:');
    const interactions = new InteractionsStore(store.database);
    const lates: { own: string; tainted: boolean }[] = [];
    const questions = new Questions({
      store: interactions,
      id: () => 'int_cccccccc01',
      resume: (_c, _t, late) => lates.push(late),
    });
    questions.seen(CHAT);
    const turn = { signal: new AbortController().signal, deadline: Date.now() + 12 * 60_000, tainted: false };
    const asking = questions.ask(CHAT, { questions: [one()] }, turn);
    await vi.advanceTimersByTimeAsync(QUESTION_MS);
    await asking;
    expect(
      questions.answer(CHAT, 'int_cccccccc01', { skip: false, answers: [{ picked: [], other: 'next Monday' }] }),
    ).toBe(true);
    expect(lates).toEqual([{ own: 'next Monday', tainted: false }]);

    const second = new Questions({
      store: interactions,
      id: () => 'int_cccccccc02',
      resume: (_c, _t, late) => lates.push(late),
    });
    second.seen(CHAT);
    const tainted = { ...turn, deadline: Date.now() + 12 * 60_000, tainted: true };
    const later = second.ask(CHAT, { questions: [one()] }, tainted);
    await vi.advanceTimersByTimeAsync(QUESTION_MS);
    await later;
    expect(second.answer(CHAT, 'int_cccccccc02', { skip: false, answers: [{ picked: [0] }] })).toBe(true);
    expect(lates.at(-1)).toEqual({ own: '', tainted: true });
  });

  it("a deleted chat's parked card can no longer start a turn", async () => {
    vi.useFakeTimers();
    const store = new AvaStore(':memory:');
    const lates: unknown[] = [];
    const questions = new Questions({
      store: new InteractionsStore(store.database),
      id: () => 'int_cccccccc03',
      resume: (_c, _t, late) => lates.push(late),
    });
    questions.seen(CHAT);
    const asking = questions.ask(
      CHAT,
      { questions: [one()] },
      { signal: new AbortController().signal, deadline: Date.now() + 12 * 60_000 },
    );
    await vi.advanceTimersByTimeAsync(QUESTION_MS);
    await asking;
    questions.dropChat(CHAT);
    expect(questions.answer(CHAT, 'int_cccccccc03', { skip: true })).toBe(false);
    expect(lates).toEqual([]);
  });
});

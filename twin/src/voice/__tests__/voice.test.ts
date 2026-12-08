import { describe, expect, it } from 'vitest';
import { describe as sentences, stylePass, Tally } from '../card';
import { distance, measure, vectorOf } from '../features';

const casual = [
  'i dey come',
  'no wahala 😂',
  'omw',
  'lol ok',
  'abeg give me 5 mins',
  'yeah what time',
  'i go call you back',
  'seen',
  'how far',
  'my guy',
];
const formal = [
  'Good morning sir.',
  'Received, thank you.',
  'I will share the report today.',
  'Yes sir, noted.',
  'Kindly confirm the time.',
  'Thank you very much sir.',
];

const cardOf = (texts: string[], repeat = 4) => {
  const tally = new Tally();
  for (let round = 0; round < repeat; round += 1)
    for (const text of texts) tally.add({ text, opens: false, closes: false, turnStart: true, delayMs: 60_000 });
  return tally.card('all', null);
};

describe('measuring a message', () => {
  it('sees how it starts, how it ends and what is in it', () => {
    expect(measure('i dey come')).toMatchObject({
      start: 'lower',
      end: 'none',
      words: 3,
      languages: ['pidgin'],
      lowerI: 1,
    });
    expect(measure('Good morning sir.')).toMatchObject({
      start: 'upper',
      end: 'stop',
      greeting: 'good morning sir',
      honorifics: ['sir'],
    });
    expect(measure('no wahala 😂')).toMatchObject({ end: 'emoji', emoji: ['😂'], affirm: 'no wahala' });
    expect(measure('ok sir')).toMatchObject({ affirm: 'ok sir' });
    expect(measure('WHAT??')).toMatchObject({ multi: true, end: 'question' });
    expect(measure('lol ok').laughs).toEqual(['lol']);
  });
});

describe('the style card', () => {
  it('counts the habits and says them in sentences', () => {
    const card = cardOf(casual);
    expect(card.caps.lowerStart).toBe(1);
    expect(card.punct.endStop).toBe(0);
    expect(card.emoji.rate).toBeCloseTo(0.1);
    expect(card.emoji.top[0].v).toBe('😂');
    expect(card.languages.map(language => language.id)).toContain('pidgin');
    const said = sentences(card).join(' ');
    expect(said).toMatch(/lower case/);
    expect(said).toMatch(/never ends a message with a full stop/);
    expect(said).toMatch(/Pidgin/);
    expect(said).toMatch(/casual/);
    expect(sentences(cardOf(formal)).join(' ')).toMatch(/formal and polite/);
  });

  it('says "1 word", not "1 words" (hand QA 2026-12-08)', () => {
    const said = sentences(cardOf(['ok', 'yes', 'seen', 'k', 'sure'])).join(' ');
    expect(said).toMatch(/about 1 word,/);
    expect(said).not.toMatch(/\b1 words\b/);
    expect(sentences(cardOf(casual)).join(' ')).toMatch(/about \d+ words,/);
  });

  it('holds no message, only counts and the user’s most used small forms', () => {
    const json = JSON.stringify(cardOf([...casual, 'the gate code is 4471 keep it safe']));
    expect(json).not.toMatch(/4471|gate code/);
  });

  it('tells the user’s two ways of writing apart', () => {
    const friend = cardOf(casual);
    const work = cardOf(formal);
    const near = (text: string, card: ReturnType<typeof cardOf>) => distance(vectorOf(measure(text)), card.profile);
    expect(near('almost there lol', friend)).toBeLessThan(near('almost there lol', work));
    expect(near('Thank you, I will confirm tomorrow.', work)).toBeLessThan(
      near('Thank you, I will confirm tomorrow.', friend),
    );
  });
});

describe('the style pass', () => {
  it('pulls a stiff draft to a casual card without adding a word', () => {
    expect(stylePass('Sure, here is a draft: "I will be there soon. I am on my way!"', cardOf(casual))).toBe(
      'i will be there soon. i am on my way',
    );
    expect(stylePass('I will be there soon 🙂.', cardOf(formal))).toBe('I will be there soon.');
    expect(stylePass('on my way to the office now', cardOf(formal))).toBe('On my way to the office now.');
  });

  it('leaves a draft alone when too little is known', () => {
    expect(stylePass('I will be there soon.', cardOf(casual.slice(0, 3), 1))).toBe('I will be there soon.');
  });

  it('drops whole sentences from a draft far longer than the user writes', () => {
    const long = 'i dey come. ' + 'this is another long sentence that says very little at all. '.repeat(6);
    const passed = stylePass(long, cardOf(casual));
    // The second sentence would take it past what this person ever writes: it stops at the first
    expect(passed).toBe('i dey come');
  });
});

import { emojiOf, fold, sameWords, words } from '../text';
import {
  AFFIRM,
  AFFIRM_TAIL,
  FUNCTION_WORDS,
  GREETING,
  HONORIFICS,
  LANGUAGES,
  LAUGH,
  POLITE,
  SHORT_FORMS,
  SIGNOFF,
  WEAK_MARKERS,
} from './lexicons';
import type { LanguageLexicon } from './lexicons';

/**
 * What one message shows about how its author writes. Everything the card counts and everything the style distance
 * compares starts here, so a draft and a real message are measured by the same code.
 */

export interface Measured {
  words: number;
  chars: number;
  // The first character that is a letter: lower case, upper case, or the message does not start with a letter
  start: 'lower' | 'upper' | 'none';
  end: 'stop' | 'question' | 'bang' | 'none' | 'emoji' | 'other';
  lowerI: number;
  upperI: number;
  capsWords: number;
  multi: boolean;
  ellipsis: boolean;
  commas: number;
  emoji: string[];
  laughs: string[];
  greeting: string | null;
  affirm: string | null;
  signoff: string | null;
  languages: string[];
  honorifics: string[];
  shortForms: number;
  polite: boolean;
  tokens: string[];
}

const HONORIFIC_SET = new Set(HONORIFICS);
const LETTER = /\p{L}/u;

export function measure(text: string, lexicons: LanguageLexicon[] = LANGUAGES): Measured {
  const trimmed = text.trim();
  const tokens = words(trimmed);
  const emoji = emojiOf(trimmed);
  const bare = trimmed.replace(/\p{Extended_Pictographic}|️|‍|[\u{1F3FB}-\u{1F3FF}]/gu, '').trim();
  const first = bare.match(/[\p{L}\p{N}]/u)?.[0] ?? '';
  let start: Measured['start'] = 'none';
  if (first && LETTER.test(first)) start = first === first.toLowerCase() ? 'lower' : 'upper';
  let end: Measured['end'] = 'other';
  if (!bare || /(?:\p{Extended_Pictographic}|️|[\u{1F3FB}-\u{1F3FF}])\s*$/u.test(trimmed)) end = 'emoji';
  else if (/\.{2,}$|…$/.test(bare)) end = 'other';
  else if (/\.$/.test(bare)) end = 'stop';
  else if (/\?+$/.test(bare)) end = 'question';
  else if (/!+$/.test(bare)) end = 'bang';
  else if (/[\p{L}\p{N}]$/u.test(bare)) end = 'none';

  const rawWords = bare.split(/\s+/).filter(Boolean);
  const capsWords = rawWords.filter(word => /^[\p{Lu}]{3,}[.,!?]*$/u.test(word)).length;
  const laughs: string[] = [];
  for (const [pattern, form] of LAUGH) if (pattern.test(trimmed)) laughs.push(form);

  const greetingMatch = GREETING.exec(bare);
  const greeting = greetingMatch
    ? fold(greetingMatch[0])
        .replace(/[\s,]+/g, ' ')
        .trim()
    : null;

  // A yes or an okay: the whole message, give or take a trailing "o" or "sir"
  let affirm: string | null = null;
  if (tokens.length > 0 && tokens.length <= 4) {
    const plain = sameWords(bare);
    const parts = plain.split(' ');
    const head = AFFIRM_TAIL.has(parts[parts.length - 1]) && parts.length > 1 ? parts.slice(0, -1).join(' ') : plain;
    if (AFFIRM.has(plain) || AFFIRM.has(head)) affirm = fold(bare).replace(/\s+/g, ' ').trim();
  }
  const signoffMatch = affirm ? null : SIGNOFF.exec(bare);
  const signoff = signoffMatch ? fold(signoffMatch[1]) : null;

  const tokenSet = new Set(tokens);
  const languages: string[] = [];
  for (const lexicon of lexicons) {
    const strong = lexicon.markers.some(marker => !WEAK_MARKERS.has(marker) && tokenSet.has(marker));
    const weak = lexicon.markers.filter(marker => WEAK_MARKERS.has(marker) && tokenSet.has(marker)).length;
    if (strong || weak >= 2) languages.push(lexicon.id);
  }

  return {
    words: tokens.length,
    chars: trimmed.length,
    start,
    end,
    lowerI: (bare.match(/(?:^|\s)i(?=\s|$|['’])/g) ?? []).length,
    upperI: (bare.match(/(?:^|\s)I(?=\s|$|['’])/g) ?? []).length,
    capsWords,
    multi: /[!?]{2,}/.test(bare),
    ellipsis: /\.{2,}|…/.test(bare),
    commas: (bare.match(/,/g) ?? []).length,
    emoji,
    laughs,
    greeting,
    affirm,
    signoff,
    languages,
    honorifics: tokens.filter(token => HONORIFIC_SET.has(token)),
    shortForms: tokens.filter(token => SHORT_FORMS.has(token)).length,
    polite: POLITE.test(bare),
    tokens,
  };
}

// The numbers a message is compared by. The first block is the card's own habits; the second, function-word rates.
export const HABIT_FEATURES = [
  'length',
  'lower_start',
  'upper_start',
  'end_stop',
  'end_none',
  'end_question',
  'bang',
  'emoji',
  'laugh',
  'caps',
  'short_forms',
  'other_language',
  'commas',
  'multi_punct',
  'lower_i',
] as const;
export const FEATURES: string[] = [...HABIT_FEATURES, ...FUNCTION_WORDS.map(word => `w:${word}`)];
export const HABITS = HABIT_FEATURES.length;

export function vectorOf(measured: Measured): number[] {
  const count = Math.max(1, measured.words);
  const habits = [
    Math.log2(1 + measured.words),
    measured.start === 'lower' ? 1 : 0,
    measured.start === 'upper' ? 1 : 0,
    measured.end === 'stop' ? 1 : 0,
    measured.end === 'none' ? 1 : 0,
    measured.end === 'question' ? 1 : 0,
    measured.end === 'bang' || measured.multi ? 1 : 0,
    Math.min(1, measured.emoji.length / count),
    measured.laughs.length ? 1 : 0,
    Math.min(1, measured.capsWords / count),
    Math.min(1, measured.shortForms / count),
    measured.languages.length ? 1 : 0,
    Math.min(1, measured.commas / count),
    measured.multi || measured.ellipsis ? 1 : 0,
    measured.lowerI + measured.upperI ? measured.lowerI / (measured.lowerI + measured.upperI) : 0.5,
  ];
  const counts = new Map<string, number>();
  for (const token of measured.tokens) counts.set(token, (counts.get(token) ?? 0) + 1);
  return [...habits, ...FUNCTION_WORDS.map(word => (counts.get(word) ?? 0) / count)];
}

export interface Profile {
  mean: number[];
  sd: number[];
}

// A habit nobody varies on would divide by nothing; this is the least spread a feature is given
const SD_FLOOR = 0.08;
const CLIP = 3;

/**
 * How far a vector is from a profile: the mean absolute difference in units of the user's own spread, clipped, with
 * the habits weighing three times the function words. 0 is "exactly typical"; around 1 is an ordinary message.
 */
export function distance(vector: number[], profile: Profile): number {
  let habits = 0;
  let functionWords = 0;
  for (let index = 0; index < vector.length; index += 1) {
    const spread = Math.max(profile.sd[index] ?? 0, SD_FLOOR);
    const off = Math.min(CLIP, Math.abs(vector[index] - (profile.mean[index] ?? 0)) / spread);
    if (index < HABITS) habits += off;
    else functionWords += off;
  }
  const words = vector.length - HABITS;
  return 0.75 * (habits / HABITS) + 0.25 * (words > 0 ? functionWords / words : 0);
}

export function meanVector(vectors: number[][]): number[] {
  const sum = new Array<number>(FEATURES.length).fill(0);
  for (const vector of vectors) for (let index = 0; index < sum.length; index += 1) sum[index] += vector[index] ?? 0;
  return sum.map(total => (vectors.length ? total / vectors.length : 0));
}

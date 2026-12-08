import { EMOJI, median, quantile } from '../text';
import { FEATURES, measure, vectorOf } from './features';
import type { Measured, Profile } from './features';
import { FAMILY_HONORIFICS, FORMAL_HONORIFICS, FRIEND_HONORIFICS, LANGUAGES } from './lexicons';
import type { LanguageLexicon } from './lexicons';

/**
 * The style card (docs/twin/architecture.md, "Your voice"): what the user's own messages to a scope (everyone, a
 * group, one person) measure to. A tally counts; a card is the tally as rates, blended with its parent's by how much
 * data there is, so ten messages to someone borrow from their group instead of being taken at their word.
 */

// Bumped when what is measured, or how, changes: older cards are rebuilt
export const STYLE_ALGO = 'card-1';
// How many of a parent's messages a child's own count is weighed against
export const SHRINK = 25;
const SAMPLE_MAX = 4000;
const FORMS_SHOWN = 6;

export interface OwnMessage {
  text: string;
  // Opens one of the user's turns after a long silence in that chat: where a greeting would go
  opens: boolean;
  // Closes one before a long silence: where a sign-off would go
  closes: boolean;
  // First message of a turn (several short messages in a row are one turn)
  turnStart: boolean;
  // How long after the other person's message this turn began, when both times are known
  delayMs: number | null;
}

type Counts = Map<string, number>;
const bump = (counts: Counts, key: string, by = 1) => counts.set(key, (counts.get(key) ?? 0) + by);

export class Tally {
  n = 0;
  turns = 0;
  private readonly lengths: number[] = [];
  private readonly delays: number[] = [];
  private chars = 0;
  private starts = { lower: 0, upper: 0 };
  private ends = { stop: 0, question: 0, bang: 0, none: 0, emoji: 0, other: 0 };
  private lowerI = 0;
  private upperI = 0;
  private capsMessages = 0;
  private multi = 0;
  private ellipsis = 0;
  private commas = 0;
  private words = 0;
  private emojiMessages = 0;
  private emojiTotal = 0;
  private readonly emoji: Counts = new Map();
  private laughMessages = 0;
  private readonly laughs: Counts = new Map();
  private greetSpots = 0;
  private greetHits = 0;
  private readonly greetings: Counts = new Map();
  private readonly affirms: Counts = new Map();
  private signSpots = 0;
  private signHits = 0;
  private readonly signoffs: Counts = new Map();
  private readonly languages: Counts = new Map();
  private honorificMessages = 0;
  private readonly honorifics: Counts = new Map();
  private shortForms = 0;
  private polite = 0;
  private readonly sum = new Array<number>(FEATURES.length).fill(0);
  private readonly squares = new Array<number>(FEATURES.length).fill(0);

  constructor(private readonly lexicons: LanguageLexicon[] = LANGUAGES) {}

  add(message: OwnMessage, measured: Measured = measure(message.text, this.lexicons)): void {
    this.n += 1;
    if (message.turnStart) this.turns += 1;
    if (this.lengths.length < SAMPLE_MAX) this.lengths.push(measured.words);
    if (message.delayMs !== null && message.delayMs >= 0 && this.delays.length < SAMPLE_MAX) {
      this.delays.push(message.delayMs);
    }
    this.chars += measured.chars;
    this.words += measured.words;
    if (measured.start !== 'none') this.starts[measured.start] += 1;
    this.ends[measured.end] += 1;
    this.lowerI += measured.lowerI;
    this.upperI += measured.upperI;
    if (measured.capsWords) this.capsMessages += 1;
    if (measured.multi) this.multi += 1;
    if (measured.ellipsis) this.ellipsis += 1;
    this.commas += measured.commas;
    if (measured.emoji.length) this.emojiMessages += 1;
    this.emojiTotal += measured.emoji.length;
    for (const each of measured.emoji) bump(this.emoji, each);
    if (measured.laughs.length) this.laughMessages += 1;
    for (const laugh of measured.laughs) bump(this.laughs, laugh);
    if (message.opens) {
      this.greetSpots += 1;
      if (measured.greeting) {
        this.greetHits += 1;
        bump(this.greetings, measured.greeting);
      }
    }
    if (measured.affirm) bump(this.affirms, measured.affirm);
    if (message.closes) {
      this.signSpots += 1;
      if (measured.signoff) {
        this.signHits += 1;
        bump(this.signoffs, measured.signoff);
      }
    }
    for (const language of measured.languages) bump(this.languages, language);
    if (measured.honorifics.length) this.honorificMessages += 1;
    for (const honorific of measured.honorifics) bump(this.honorifics, honorific);
    this.shortForms += measured.shortForms;
    if (measured.polite) this.polite += 1;
    const vector = vectorOf(measured);
    for (let index = 0; index < vector.length; index += 1) {
      this.sum[index] += vector[index];
      this.squares[index] += vector[index] * vector[index];
    }
  }

  /** The tally as a card, leaning on `parent` where its own count is small. */
  card(scope: string, parent: StyleCard | null): StyleCard {
    const own = this.n;
    const lean = (value: number, weight: number, pick: (card: StyleCard) => number) =>
      parent ? (value * weight + pick(parent) * SHRINK) / (weight + SHRINK) : value;
    const rate = (count: number, total: number) => (total > 0 ? count / total : 0);
    const leanRate = (count: number, total: number, pick: (card: StyleCard) => number) =>
      parent ? (count + pick(parent) * SHRINK) / (total + SHRINK) : rate(count, total);
    const forms = (counts: Counts, pick: (card: StyleCard) => Form[]): Form[] => {
      const total = [...counts.values()].reduce((sum, count) => sum + count, 0);
      const merged = new Map<string, number>();
      for (const [value, count] of counts) merged.set(value, count);
      // The parent's forms count as a few sightings, so a thin list is filled out, not replaced
      const prior = parent ? Math.min(SHRINK / 5, 5) : 0;
      if (parent) for (const form of pick(parent)) merged.set(form.v, (merged.get(form.v) ?? 0) + form.share * prior);
      const sum = total + (parent && pick(parent).length ? prior : 0);
      return [...merged]
        .map(([v, count]) => ({ v, share: sum > 0 ? count / sum : 0 }))
        .sort((a, b) => b.share - a.share || a.v.localeCompare(b.v))
        .slice(0, FORMS_SHOWN);
    };
    const letterStarts = this.starts.lower + this.starts.upper;
    const iTotal = this.lowerI + this.upperI;
    const mean = this.sum.map((total, index) =>
      parent ? (total + parent.profile.mean[index] * SHRINK) / (own + SHRINK) : own ? total / own : 0,
    );
    const sd = this.squares.map((squares, index) => {
      const ownMean = own ? this.sum[index] / own : 0;
      const variance = own ? Math.max(0, squares / own - ownMean * ownMean) : 0;
      const blended = parent ? (variance * own + parent.profile.sd[index] ** 2 * SHRINK) / (own + SHRINK) : variance;
      return Math.sqrt(blended);
    });
    const honorificForms = forms(this.honorifics, card => card.formality.honorifics);
    const formalShare = honorificForms
      .filter(form => FORMAL_HONORIFICS.has(form.v))
      .reduce((sum, form) => sum + form.share, 0);
    const honorificRate = leanRate(this.honorificMessages, own, card => card.formality.honorificRate);
    const card: StyleCard = {
      algo: STYLE_ALGO,
      scope,
      messages: own,
      support: own + (parent?.support ?? 0),
      basis: scope,
      length: {
        medianWords: lean(median(this.lengths) ?? 0, own, card => card.length.medianWords),
        p90Words: lean(quantile(this.lengths, 0.9) ?? 0, own, card => card.length.p90Words),
        meanChars: lean(own ? this.chars / own : 0, own, card => card.length.meanChars),
        perTurn: lean(this.turns ? own / this.turns : 1, this.turns, card => card.length.perTurn),
      },
      caps: {
        lowerStart: leanRate(this.starts.lower, letterStarts, card => card.caps.lowerStart),
        lowerI: leanRate(this.lowerI, iTotal, card => card.caps.lowerI),
        shouting: leanRate(this.capsMessages, own, card => card.caps.shouting),
      },
      punct: {
        endStop: leanRate(this.ends.stop, own, card => card.punct.endStop),
        endNone: leanRate(this.ends.none + this.ends.emoji, own, card => card.punct.endNone),
        bang: leanRate(this.ends.bang, own, card => card.punct.bang),
        multi: leanRate(this.multi, own, card => card.punct.multi),
        ellipsis: leanRate(this.ellipsis, own, card => card.punct.ellipsis),
        commasPerWord: leanRate(this.commas, this.words, card => card.punct.commasPerWord),
      },
      emoji: {
        rate: leanRate(this.emojiMessages, own, card => card.emoji.rate),
        perMessage: leanRate(this.emojiTotal, own, card => card.emoji.perMessage),
        top: forms(this.emoji, card => card.emoji.top),
      },
      laughs: {
        rate: leanRate(this.laughMessages, own, card => card.laughs.rate),
        forms: forms(this.laughs, card => card.laughs.forms),
      },
      greetings: {
        rate: leanRate(this.greetHits, this.greetSpots, card => card.greetings.rate),
        forms: forms(this.greetings, card => card.greetings.forms),
      },
      affirm: { forms: forms(this.affirms, card => card.affirm.forms) },
      signoffs: {
        rate: leanRate(this.signHits, this.signSpots, card => card.signoffs.rate),
        forms: forms(this.signoffs, card => card.signoffs.forms),
      },
      languages: this.lexicons
        .map(lexicon => ({
          id: lexicon.id,
          label: lexicon.label,
          rate: leanRate(
            this.languages.get(lexicon.id) ?? 0,
            own,
            card => card.languages.find(language => language.id === lexicon.id)?.rate ?? 0,
          ),
        }))
        .filter(language => language.rate >= 0.02)
        .sort((a, b) => b.rate - a.rate),
      formality: {
        score: 0,
        honorificRate,
        honorifics: honorificForms,
        shortForms: leanRate(this.shortForms, this.words, card => card.formality.shortForms),
        polite: leanRate(this.polite, own, card => card.formality.polite),
      },
      speed: {
        medianReplyMs: this.delays.length >= 3 ? median(this.delays) : (parent?.speed.medianReplyMs ?? null),
      },
      profile: { mean, sd },
    };
    card.formality.score = formalityOf(card, formalShare);
    return card;
  }
}

export interface Form {
  v: string;
  share: number;
}

export interface StyleCard {
  algo: string;
  scope: string;
  // How many of the user's own messages this scope has
  messages: number;
  // Those, plus the ones behind the scopes it leans on: how much the numbers can be trusted
  support: number;
  // The scope the numbers really come from, when a person or group had too little of their own
  basis: string;
  length: { medianWords: number; p90Words: number; meanChars: number; perTurn: number };
  caps: { lowerStart: number; lowerI: number; shouting: number };
  punct: { endStop: number; endNone: number; bang: number; multi: number; ellipsis: number; commasPerWord: number };
  emoji: { rate: number; perMessage: number; top: Form[] };
  laughs: { rate: number; forms: Form[] };
  greetings: { rate: number; forms: Form[] };
  affirm: { forms: Form[] };
  signoffs: { rate: number; forms: Form[] };
  languages: { id: string; label: string; rate: number }[];
  formality: { score: number; honorificRate: number; honorifics: Form[]; shortForms: number; polite: number };
  speed: { medianReplyMs: number | null };
  profile: Profile;
}

const clamp = (value: number) => Math.max(0, Math.min(1, value));

/** 0 (as casual as it gets) to 1 (formal), from the habits that move with it. */
function formalityOf(card: StyleCard, formalShare: number): number {
  const local = card.languages.reduce((sum, language) => sum + language.rate, 0);
  return clamp(
    0.45 +
      0.2 * (1 - 2 * card.caps.lowerStart) +
      0.15 * card.punct.endStop +
      0.35 * card.formality.honorificRate * formalShare +
      0.15 * card.formality.polite -
      1.5 * card.formality.shortForms -
      0.15 * card.laughs.rate -
      0.1 * card.emoji.rate -
      0.15 * Math.min(1, local),
  );
}

export type GroupGuess = 'family' | 'friend' | 'work' | 'customer' | 'other';

/** The group a person's card suggests, from how the user addresses and writes to them. */
export function groupFromCard(card: StyleCard): GroupGuess | null {
  if (card.messages < 8) return null;
  const share = (set: Set<string>) =>
    card.formality.honorifics.filter(form => set.has(form.v)).reduce((sum, form) => sum + form.share, 0) *
    card.formality.honorificRate;
  if (share(FAMILY_HONORIFICS) >= 0.04) return 'family';
  if (share(FORMAL_HONORIFICS) >= 0.05 || card.formality.score >= 0.68) return 'work';
  if (share(FRIEND_HONORIFICS) >= 0.04 || card.formality.score <= 0.38) return 'friend';
  return null;
}

const percent = (value: number) => `${Math.round(value * 100)}%`;
const list = (forms: Form[], count = 3) =>
  forms
    .filter(form => form.share >= 0.08)
    .slice(0, count)
    .map(form => `"${form.v}"`)
    .join(', ');

/** The card as sentences the user can read, and a model can follow. Only what the numbers support is said. */
export function describe(card: StyleCard): string[] {
  const lines: string[] = [];
  const { length, caps, punct, emoji, laughs, greetings, affirm, signoffs, languages, formality } = card;
  const size =
    length.medianWords <= 4
      ? 'very short'
      : length.medianWords <= 9
        ? 'short'
        : length.medianWords <= 20
          ? 'medium'
          : 'long';
  const median = Math.max(1, Math.round(length.medianWords));
  lines.push(
    `Messages are ${size}: about ${median} ${median === 1 ? 'word' : 'words'}, rarely over ${Math.max(2, Math.round(length.p90Words))}.`,
  );
  if (length.perTurn >= 1.6)
    lines.push(
      `Often sends ${length.perTurn >= 2.4 ? 'several' : 'two'} short messages in a row instead of one long one.`,
    );
  if (caps.lowerStart >= 0.7) lines.push('Starts messages in lower case.');
  else if (caps.lowerStart <= 0.25) lines.push('Starts messages with a capital letter.');
  if (caps.lowerI >= 0.7) lines.push('Writes "i" in lower case.');
  if (punct.endStop <= 0.12) lines.push('Almost never ends a message with a full stop.');
  else if (punct.endStop >= 0.6) lines.push('Ends messages with a full stop.');
  if (punct.bang >= 0.15 || punct.multi >= 0.1)
    lines.push(`Uses exclamation marks${punct.multi >= 0.1 ? ', sometimes doubled ("!!", "??")' : ''}.`);
  if (punct.ellipsis >= 0.1) lines.push('Uses "..." often.');
  if (emoji.rate <= 0.03) lines.push('Does not use emoji.');
  else {
    const top = emoji.top
      .filter(form => form.share >= 0.1)
      .slice(0, 4)
      .map(form => form.v)
      .join(' ');
    lines.push(`Uses emoji in about ${percent(emoji.rate)} of messages${top ? `, mostly ${top}` : ''}.`);
  }
  if (laughs.rate >= 0.04 && laughs.forms.length) lines.push(`Laughs with ${list(laughs.forms)}.`);
  if (greetings.rate >= 0.5 && greetings.forms.length)
    lines.push(`Usually opens with a greeting: ${list(greetings.forms)}.`);
  else if (greetings.rate <= 0.15) lines.push('Usually starts without a greeting.');
  else if (greetings.forms.length) lines.push(`Sometimes opens with ${list(greetings.forms)}.`);
  if (affirm.forms.length) lines.push(`Says yes or okay as ${list(affirm.forms, 4)}.`);
  if (signoffs.rate >= 0.25 && signoffs.forms.length) lines.push(`Signs off with ${list(signoffs.forms)}.`);
  const mixed = languages.filter(language => language.rate >= 0.05);
  if (mixed.length) {
    lines.push(
      `Mixes English with ${mixed.map(language => `${language.label} (about ${percent(language.rate)} of messages)`).join(' and ')}.`,
    );
  }
  const address = formality.honorifics.filter(form => form.share >= 0.15).slice(0, 3);
  if (formality.honorificRate >= 0.08 && address.length)
    lines.push(`Addresses them as ${address.map(form => `"${form.v}"`).join(', ')}.`);
  if (formality.shortForms >= 0.04) lines.push('Uses short forms ("u", "pls", "dont").');
  lines.push(
    formality.score >= 0.65
      ? 'Tone: formal and polite.'
      : formality.score <= 0.4
        ? 'Tone: casual.'
        : 'Tone: friendly, neither stiff nor slangy.',
  );
  return lines;
}

// What a model tends to add that nobody texts
const ASSISTANT_OPENERS =
  /^(?:sure[,!.]?|certainly[,!.]?|of course[,!.]?|here(?:'s| is) (?:a |the |your )?(?:draft|reply|message)[^:\n]*:)\s*/i;

/**
 * Pulls a draft back to the card: the habits that are near-certain for this scope are applied as rules. A model
 * writes the content; this makes it look like the user typed it. Never adds words.
 */
export function stylePass(draft: string, card: StyleCard): string {
  let text = draft.trim();
  for (let turn = 0; turn < 3 && ASSISTANT_OPENERS.test(text); turn += 1)
    text = text.replace(ASSISTANT_OPENERS, '').trim();
  // A reply wrapped in quotes, as models hand them over
  if (/^["“].*["”]$/s.test(text) && (text.match(/["“”]/g) ?? []).length === 2) text = text.slice(1, -1).trim();
  if (card.support < 20) return text;
  // Far longer than this person ever writes: whole sentences are dropped from the end, never cut
  const cap = Math.max(12, Math.round(card.length.p90Words * 2.5));
  if (text.split(/\s+/).length > cap) {
    const sentences = text.match(/[^.!?\n]+[.!?]*\s*/g) ?? [text];
    let kept = '';
    for (const sentence of sentences) {
      if (kept && (kept + sentence).split(/\s+/).length > cap) break;
      kept += sentence;
    }
    text = kept.trim();
  }
  if (card.emoji.rate <= 0.03)
    text = text
      .replace(EMOJI, '')
      .replace(/[ \t]{2,}/g, ' ')
      .replace(/[ \t]+([.,!?])/g, '$1')
      .trim();
  if (card.caps.lowerStart >= 0.75) {
    text = text.replace(
      /(^|[.!?]\s+|\n)(\p{Lu})(?=\p{Ll}|\s|$)/gu,
      (_, lead: string, letter: string) => lead + letter.toLowerCase(),
    );
    if (card.caps.lowerI >= 0.7) text = text.replace(/(^|\s)I(?=\s|$|['’])/g, '$1i');
  } else if (card.caps.lowerStart <= 0.2) {
    text = text.replace(/(^|[.!?]\s+|\n)(\p{Ll})/gu, (_, lead: string, letter: string) => lead + letter.toUpperCase());
  }
  if (card.punct.endStop <= 0.12) {
    text = text
      .split('\n')
      .map(line => line.replace(/(?<=[\p{L}\p{N}])\.$/u, ''))
      .join('\n');
  } else if (card.punct.endStop >= 0.75 && /[\p{L}\p{N}]$/u.test(text) && text.split(/\s+/).length >= 4) text += '.';
  if (card.punct.bang <= 0.03 && card.punct.multi <= 0.03)
    text = text.replace(/!+/g, card.punct.endStop >= 0.5 ? '.' : '');
  return text.trim();
}

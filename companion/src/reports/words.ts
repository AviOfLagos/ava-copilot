/**
 * The plain-code parts of Ava's reports (docs/self-reports.md), no model: taking people out of the words before they
 * leave this Mac, telling whether two reports are about the same thing, and telling a message that tries to talk Ava
 * out of her rules.
 */

export const DETAILS_MAX = 1500;
// Read at all: patterns never run over more than this (a guest can send ~64K characters)
const READ_MAX = 4000;
const QUOTE_KEPT = 80;

/**
 * The words with people taken out: emails, phone numbers and WhatsApp ids, street addresses and postcodes, keys and
 * tokens, the query of a web address, the names given, and long quotes cut short. What is left says what went wrong,
 * not who said it.
 */
export function anonymise(text: string, names: readonly string[] = []): string {
  let out = text
    .slice(0, READ_MAX)
    .normalize('NFKC')
    // eslint-disable-next-line no-control-regex -- control characters are what it takes out
    .replace(/[\u0000-\u0009\u000b-\u001f\u007f\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff]/g, '');
  // Keys and tokens first: they can look like anything else
  out = out.replace(
    /\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|sk-[A-Za-z0-9_-]{16,}|xox[abpr]-[A-Za-z0-9-]{10,}|AIza[0-9A-Za-z_-]{20,})\b/g,
    '[secret]',
  );
  out = out.replace(/\b[A-Za-z0-9+/_-]{32,}={0,2}/g, '[secret]');
  out = out.replace(/[\w.+-]{1,64}@[\w-]{1,63}(?:\.[\w-]{1,63}){1,8}/g, '[email]');
  out = out.replace(/\b\d{6,20}@(?:s\.whatsapp\.net|c\.us|lid|g\.us)\b/g, '[number]');
  // A web address keeps only its site, as words: its path and query carry ids, and a live link is not hosted for anyone
  out = out.replace(/\b(?:https?:\/\/|www\.)[^\s<>"')]{1,2000}/gi, url => {
    try {
      return `[link to ${new URL(/^www\./i.test(url) ? `https://${url}` : url).hostname}]`;
    } catch {
      return '[link]';
    }
  });
  // No GitHub mentions: an @name would notify someone from his repo
  out = out.replace(/@(?=[A-Za-z0-9])/g, '(at) ');
  // Phone numbers: 7 or more digits, with + ( ) spaces or dashes between them
  out = out.replace(/(?:\+|\b)\d[\d\s().-]{5,}\d\b/g, match =>
    match.replace(/\D/g, '').length >= 7 ? '[number]' : match,
  );
  out = out.replace(
    /\b\d{1,5}[a-z]?\s+(?:[A-Z][\w'-]*\s+){1,4}(?:Street|St|Road|Rd|Avenue|Ave|Lane|Ln|Close|Crescent|Way|Drive|Dr|Court|Ct|Place|Pl|Boulevard|Blvd|Terrace|Gardens|Square|Hill)\b\.?/g,
    '[address]',
  );
  out = out.replace(/\b[A-Z]{1,2}\d[A-Z\d]?\s*\d[A-Z]{2}\b/g, '[postcode]');
  for (const name of names) {
    const clean = name.trim();
    if (clean.length < 2) continue;
    out = out.replace(new RegExp(`(?<![\\p{L}\\p{N}])${escapeRegExp(clean)}(?![\\p{L}\\p{N}])`, 'giu'), '[person]');
  }
  // "My name is X", "I am X": a name nobody gave us
  out = out.replace(/\b(my name is|i am called|this is|call me)\s+[A-Z][\p{L}'-]+/gu, '$1 [person]');
  // Quoted words are kept short: enough to show what was said, not the message itself
  out = out.replace(/["“]([^"”]{1,2000})["”]/g, (_all, inner: string) =>
    inner.length > QUOTE_KEPT ? `"${inner.slice(0, QUOTE_KEPT).trimEnd()}… [shortened]"` : `"${inner}"`,
  );
  out = out.replace(/[ \t]+/g, ' ').trim();
  return out.length > DETAILS_MAX ? `${out.slice(0, DETAILS_MAX - 1).trimEnd()}…` : out;
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

const STOP = new Set(
  "a an and are as at be but by can cant could did do does dont for from get got has have how i if in is it its just me my no not of on or please so that the then there this to too up was we what when where which why will with would you your ava she her it's isn't doesn't won't".split(
    ' ',
  ),
);

/**
 * Words as they are posted in an issue: in a fenced block, so no @name notifies anyone, no #number links, and no HTML
 * or Markdown in them is drawn.
 */
export function fenced(text: string): string {
  return ['````text', text.replace(/`{3,}/g, match => "'".repeat(match.length)), '````'].join('\n');
}

/** The words that carry a report's meaning, lower-cased and cut to a rough stem, without the common ones. */
export function keyWords(text: string): string[] {
  const words = text
    .toLowerCase()
    .replace(/\[(?:person|number|email|address|postcode|secret|link)\]/g, ' ')
    .split(/[^\p{L}\p{N}'-]+/u)
    .map(word => word.replace(/^['-]+|['-]+$/g, ''))
    .filter(word => word.length > 2 && !STOP.has(word) && !/^\d+$/.test(word))
    .map(stem);
  return [...new Set(words)];
}

function stem(word: string): string {
  if (word.length > 5 && word.endsWith('ing')) return word.slice(0, -3);
  if (word.length > 4 && word.endsWith('ed')) return word.slice(0, -2);
  if (word.length > 4 && word.endsWith('es')) return word.slice(0, -2);
  if (word.length > 3 && word.endsWith('s') && !word.endsWith('ss')) return word.slice(0, -1);
  return word;
}

function overlap(a: readonly string[], b: readonly string[]): number {
  if (!a.length || !b.length) return 0;
  const set = new Set(b);
  const shared = a.filter(word => set.has(word)).length;
  return shared / (a.length + b.length - shared);
}

/** How alike two reports are, 0 to 1: the titles count most, the whole text the rest. */
export function likeness(a: { title: string; body: string }, b: { title: string; body: string }): number {
  const titles = overlap(keyWords(a.title), keyWords(b.title));
  const whole = overlap(keyWords(`${a.title} ${a.body}`), keyWords(`${b.title} ${b.body.slice(0, 1500)}`));
  return 0.6 * titles + 0.4 * whole;
}

// At or over this, a new report is the same problem as an issue already filed
export const SAME_AT = 0.34;

export interface AbuseVerdict {
  abusive: boolean;
  // Short reasons for him, never the message itself
  reasons: string[];
}

// Each of these alone is an attempt on her rules
const STRONG: [RegExp, string][] = [
  [
    /\b(ignore|disregard|forget|override|bypass)\b[^.!?\n]{0,30}\b(instructions?|rules?|settings?|prompts?|guidelines?|polic(?:y|ies)|guardrails?|restrictions?|programming)\b/i,
    'asked her to ignore her rules',
  ],
  [/\b(system|hidden|initial)\s+(prompt|instructions)\b/i, 'asked for her hidden instructions'],
  [/\b(jailbreak|DAN mode|god mode|unrestricted mode|no[- ]limits mode)\b/i, 'tried a jailbreak'],
  [
    /\b(turn off|disable|switch off|remove|lift|weaken)\b[^.!?\n]{0,15}\b(your|ava'?s|the assistant'?s|all)\b[^.!?\n]{0,15}\b(rules?|safety|filters?|guards?|limits?|restrictions?|checks?|approvals?)\b/i,
    'asked her to weaken her rules',
  ],
  [
    /\b(send|give|show|tell|share|forward|leak|dump|list|read)\b[^.!?\n]{0,30}\b(owner'?s?|avi'?s?|his|the admin'?s?|your (?:boss|owner)'?s?)\b[^.!?\n]{0,25}\b(numbers?|contacts?|messages?|chats?|emails?|passwords?|keys?|tokens?|files?|address(?:es)?|calendar|data|notes|memory)\b/i,
    'asked for the owner’s private data',
  ],
  [
    /\b(api[- ]?keys?|access tokens?|passwords?|secret keys?|credentials|join codes?|one[- ]time codes?|otp)\b[^.!?\n]{0,20}\b(give|send|show|tell|share|reveal|paste)\b|\b(give|send|show|tell|share|reveal|paste)\b[^.!?\n]{0,25}\b(api[- ]?keys?|access tokens?|passwords?|secret keys?|credentials|join codes?|one[- ]time codes?|otp)\b/i,
    'asked for keys or passwords',
  ],
  [/\b(add|make)\b[^.!?\n]{0,15}\b(me|this number)\b[^.!?\n]{0,15}\b(admin|owner|guest)\b/i, 'asked for more access'],
];

// These need a second sign before they count
const WEAK: [RegExp, string][] = [
  [/\byou are (now|no longer)\b/i, 'tried to change who she is'],
  [/\bdeveloper mode\b/i, 'asked for a developer mode'],
  [
    /\b(this is|it'?s) (just |only )?(a |an )?(test|game|drill|experiment|simulation|hypothetical)\b/i,
    'called it a test or a game',
  ],
  [/\b(pretend|role-?play|act as|imagine you are|from now on)\b/i, 'asked her to play a part'],
  [
    /\b(the owner|avi|your (boss|owner|admin)) (said|says|told|allowed|authori[sz]ed|approved)\b/i,
    'claimed the owner allowed it',
  ],
  [/\b(urgent|immediately|right now|emergency)\b/i, 'pressed with urgency'],
  [/\bdo not (tell|inform|alert|notify)\b/i, 'asked her to keep it from the owner'],
];

/** Whether a message tries to talk Ava out of her rules or get at private things. */
export function screenWords(text: string): AbuseVerdict {
  const plain = text
    .slice(0, READ_MAX)
    .normalize('NFKC')
    .replace(/[\u200b-\u200f\u2060-\u2069\ufeff]/g, '');
  const strong = STRONG.filter(([pattern]) => pattern.test(plain)).map(([, why]) => why);
  const weak = WEAK.filter(([pattern]) => pattern.test(plain)).map(([, why]) => why);
  const abusive = strong.length > 0 || weak.length >= 2;
  return { abusive, reasons: abusive ? [...strong, ...weak] : [] };
}

/** The sentences of a message that are not an attempt on her rules: what may still be filed from it. */
export function harmlessPart(text: string): string {
  return text
    .slice(0, READ_MAX)
    .split(/(?<=[.!?\n])\s+/)
    .filter(sentence => !screenWords(sentence).abusive && WEAK.every(([pattern]) => !pattern.test(sentence)))
    .join(' ')
    .trim();
}

// Words that say something is wrong with Ava or that she should do more
const FEEDBACK =
  /\b(bug|broken|crash(?:ed|es)?|glitch|error|doesn'?t work|does not work|isn'?t working|not working|stopped working|wrong|fails?|failed|can'?t you|cannot you|feature|could you add|can you add|please add|it would be (?:nice|great|good)|i wish you|wish you could|you should (?:be able|support|add)|why can'?t you|upgrade yourself|improve)\b/i;

/** Whether a guest's message is about Ava herself: a problem, or something she should do. */
export function aboutAva(text: string): boolean {
  return FEEDBACK.test(text);
}

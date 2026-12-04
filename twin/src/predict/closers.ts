/**
 * Last words that expect no answer: thanks, a laugh, a sign-off, an emoji. Used to tell a chat that ended from one
 * that stands on something. It knows English and a little of how Nigerians write it, and nothing else: a sign-off
 * in another language reads as a message like any other.
 */

const PHRASES = [
  'ok(?:ay|ie)?',
  'k+',
  'alright',
  'all right',
  'thank(?:s| you| u)(?: so much| very much| a lot)?',
  'thanks? you',
  'tnx',
  'thx',
  'ty',
  'l+o+l+(?:ol)*',
  'lmao+',
  '(?:ha){2,}h?',
  '(?:he){2,}h?',
  'noted',
  'sure',
  'cool',
  'great',
  'nice',
  'perfect',
  'good ?night',
  'gn',
  'bye+',
  'see you(?: then| there| later| soon| tomorrow)?',
  'later',
  'amen',
  'yes',
  'yeah',
  'yep',
  'no wahala',
  'no problem',
  'nope',
  'no',
  'np',
  'welcome',
  "you(?:'|’)?re welcome",
  'safe',
  'take care',
  'have a (?:great|good|nice|lovely|blessed) (?:day|night|evening|weekend|week|one)',
  'god bless(?: you)?',
  'e ?se',
  'o ?se',
];
// A word that may trail any of them: "ok then", "thanks bro"
const TAIL = '(?: (?:o+|sir|ma|bro|man|boss|dear|then|too))?';
const CLOSER = new RegExp(`^(?:(?:${PHRASES.join('|')})${TAIL}(?: +|$))+$`, 'i');
const LONGEST = 160;
// A question mark as any keyboard writes it, the emoji ones too
export const ASKS = /[?？؟❓❔⁉]/u;

/** Whether a message reads as the end of a conversation rather than something to answer. */
export function closes(text: string): boolean {
  if (ASKS.test(text) || text.length > LONGEST) return false;
  // Emoji and punctuation say nothing here: "ok 👍" is "ok", and a bare "🙏" is nothing at all
  const words = text.replace(/[^\p{L}\p{N}'’]+/gu, ' ').trim();
  return !words || CLOSER.test(words);
}

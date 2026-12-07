/**
 * One "remember" front door (issue #142): which store a sentence belongs in, decided by plain code.
 *
 * - task: something to do ("Remind me to renew the insurance", "Call the bank on Monday", "Tobin needs to ship it")
 * - person: who someone is ("Tobin is our lead developer", "Ines goes by Nes", "Kofi's email is …")
 * - note: something to look up later: a decision, a long passage, a link ("We agreed to keep the price at 29")
 * - fact: a lasting fact about the user, shown in every chat ("I bank with Harbor Mutual", "Prefers short answers")
 */

export type MemoryKind = 'fact' | 'person' | 'note' | 'task';
export const MEMORY_KINDS: MemoryKind[] = ['fact', 'person', 'note', 'task'];

// A fact about the user is one short sentence; anything longer is a note
const FACT_MAX = 280;

const TASK_OPENERS =
  /^(?:please\s+)?(?:remind me to|remind me|remember to|don'?t forget to|do not forget to|i (?:need|have|must|should|ought|'ve got|have got|gotta) to|i must|we (?:need|have|must|should) to|need to|have to|must|to-?do:?|to do:|task:)\b/i;
// A sentence that starts with one of these is an instruction to do something
const IMPERATIVES = new Set(
  'call email e-mail send book pay buy renew submit finish write review fix schedule prepare follow chase text message ping cancel order file post ship draft reply sign invite arrange collect pick drop return'.split(
    ' ',
  ),
);
// "Tobin needs to …", "ask Ines to …", "follow up with …"
const SOMEONE_TO = /\b(?:needs? to|has to|have to|must|is to|should)\b\s+\w+/i;
const ASK_TO = /^(?:[Aa]sk|[Tt]ell|[Gg]et|[Rr]emind)\s+[A-Z][\p{L}-]+(?:\s+[A-Z][\p{L}-]+)?\s+to\b/u;

const NOTE_OPENERS =
  /^(?:note:|notes?\s+(?:from|on|about)|meeting notes|we (?:decided|agreed|chose|settled)|they (?:decided|agreed)|the decision|decision:|decided:|for reference|fyi)\b/i;
const LINK = /\bhttps?:\/\/\S+/i;

// "Call me Avi", "Email is …", "Text messages are …": the first word is not an instruction there
const NOT_AN_INSTRUCTION = /^\S+\s+(?:\S+\s+)?(?:me|is|are|was|were|address|addresses)\b/i;
// Nouns a fact about the user opens with ("Name is …", "Wife's name is …", "Favourite colour is …"): never a person
const FACT_NOUNS = new Set(
  'name names company companies role job title work business startup wife husband partner spouse girlfriend boyfriend daughter son daughters sons kid kids child children baby mother father mom mum dad brother sister brothers sisters family parents parent favourite favorite email phone number address birthday age home house office team salary car dog cat pet pets goal goals plan plans budget website site timezone language languages hobby hobbies school university degree religion diet coffee tea lunch breakfast dinner gym weight height blood allergy allergies city country hometown nickname pronouns'.split(
    ' ',
  ),
);

// Words that start a sentence but are not a person's name
const NOT_A_NAME = new Set(
  "i i'm i've i'd my me we we're our us you your the a an this that these those it its he she they his her their there here monday tuesday wednesday thursday friday saturday sunday january february march april may june july august september october november december today tomorrow tonight yesterday every each always never please".split(
    ' ',
  ),
);
// What comes after a person's name in a sentence about who they are
const ABOUT_SOMEONE =
  /^(?:is|was|works|worked|runs|leads|handles|does|goes by|joined|left|manages|owns|sits|lives|prefers|likes|heads|builds|designs|writes|reports|founded|co-founded|helps|looks after|takes care|'s|’s)\b/i;

/** The name a sentence opens with ("Tobin", "Ines Varga") and what follows it, or null. */
function openingName(sentence: string): { name: string; rest: string } | null {
  // A name's letters, and an apostrophe only inside it (O'Neill), never the "'s" after it
  const match =
    /^([A-Z][\p{L}-]*(?:'[A-Z][\p{L}-]+)?(?:\s+[A-Z][\p{L}-]*(?:'[A-Z][\p{L}-]+)?)?)(?=\s|'s|’s)(.*)$/u.exec(sentence);
  if (!match) return null;
  const first = match[1].split(/\s+/)[0].toLowerCase();
  if (NOT_A_NAME.has(first) || FACT_NOUNS.has(first)) return null;
  // "Ines Varga is …" or "Ines is …": a second capitalized word that is a verb belongs to the rest
  return { name: match[1], rest: match[2].trim() };
}

const firstWord = (sentence: string) => (/^[\p{L}'-]+/u.exec(sentence)?.[0] ?? '').toLowerCase();

/** Which store a sentence belongs in. `hint` (from the caller) wins when it is a valid kind. */
export function routeMemory(raw: string, hint?: string | null): MemoryKind {
  if (hint && (MEMORY_KINDS as string[]).includes(hint)) return hint as MemoryKind;
  const sentence = raw.replace(/\s+/g, ' ').trim();
  if (!sentence) return 'fact';

  // Something to do
  if (TASK_OPENERS.test(sentence) || ASK_TO.test(sentence)) return 'task';
  if (IMPERATIVES.has(firstWord(sentence)) && !NOT_AN_INSTRUCTION.test(sentence)) return 'task';

  // Something to look up later: long, a link, a decision
  const sentences = sentence.split(/[.!?](?:\s|$)/).filter(part => part.trim()).length;
  if (sentence.length > FACT_MAX || sentences >= 3 || LINK.test(sentence) || NOTE_OPENERS.test(sentence)) return 'note';

  // A sentence about someone, by name
  const named = openingName(sentence);
  if (named) {
    if (SOMEONE_TO.test(named.rest.split(/[.;]/)[0])) return 'task';
    if (ABOUT_SOMEONE.test(named.rest) || /^(?:'s|’s)/.test(named.rest)) return 'person';
  }
  return 'fact';
}

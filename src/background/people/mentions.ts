/**
 * Names in the owner's own WhatsApp messages (issue #182): "Ada says the deck is ready", "I told Tobin", "spoke to
 * Ines Varga". Plain code, no model: a name counts only next to a word that says someone spoke or was spoken to, so
 * "Monday works" or "Great, thanks" never become people. Only messages the owner wrote are read; what others wrote
 * is theirs. A name it cannot settle is left out, never guessed.
 */

export interface Mention {
  name: string;
  // The words that made it a name: "says", "told"
  cue: string;
}

// One capitalized word, an inner apostrophe or hyphen allowed (O'Neill, Mary-Jane), and an optional second one
const NAME =
  "[A-Z][a-z\\u00C0-\\u017F]+(?:['-][A-Z]?[a-z\\u00C0-\\u017F]+)?(?:\\s+[A-Z][a-z\\u00C0-\\u017F]+(?:['-][A-Z]?[a-z\\u00C0-\\u017F]+)?)?";

// "<Name> says / said / told / asked / wants …"
const SAID_BY = new RegExp(
  `(?:^|[^\\p{L}'])(${NAME})\\s+(says|said|told|asked|asks|wants|wanted|thinks|thought|mentioned|confirmed|agreed|promised|replied|called|emailed|texted|messaged|suggested|insists|insisted|reckons|will send|is sending|sent)\\b`,
  'gu',
);
// "told / asked / spoke to / met / called <Name>", also at the start of a sentence ("Met Ada…"), and "<Name> and <Name>"
const TO_CUES = (
  'told|asked|tell|ask|remind|reminded|ping|pinged|call|called|email|emailed|text|texted|message|messaged|spoke to|' +
  'spoke with|speak to|speak with|talked to|talked with|talk to|met|meeting|meet|chatted with|heard from|cc|loop in|' +
  'looped in'
)
  .split('|')
  .map(cue => `[${cue[0].toUpperCase()}${cue[0]}]${cue.slice(1)}`)
  .join('|');
const SAID_TO = new RegExp(`\\b(${TO_CUES})\\s+(${NAME})(?:\\s+and\\s+(${NAME}))?\\b`, 'gu');

// Capitalized words that are not people
const NOT_NAMES = new Set(
  (
    'I Im Ive Id You We They He She It This That There Here What When Where Why How Who Which ' +
    'Monday Tuesday Wednesday Thursday Friday Saturday Sunday Today Tomorrow Tonight Yesterday ' +
    'January February March April May June July August September October November December ' +
    'Ok Okay Yes No Yeah Yep Nope Thanks Thank Please Sorry Hi Hello Hey Morning Evening Night Great Good Sure Cool Lol ' +
    'Everyone Everybody Someone Somebody Anyone Nobody All Team Guys Folks God Mum Mom Dad Mummy Daddy Bro Sis Boss ' +
    'Also And But So Then Just Maybe Well Oh Ah Btw Fyi Pls Abeg Sir Madam Ma Uncle Aunty Auntie ' +
    'WhatsApp Google Zoom Slack Gmail Email Meet Teams Uber Bolt Jumia Paystack ' +
    // Pronouns, and the things a business chat says were sent or confirmed ("Payment confirmed", "Invoice sent")
    'Them Him Her Us Me Payment Payments Message Messages Order Orders Invoice Invoices Receipt Room Report Transfer ' +
    'Delivery Account Booking Reservation Request Mail Package Parcel Money Cash Transaction Quote Contract Document ' +
    'Doc File Files Link Code Form Item Items Goods Stock Shipment Proof Deposit Balance Bill Ticket Price Prices ' +
    'Details Update Reminder Alert Notification Text Call Meeting Refund Refunds Product Products Sample'
  ).split(' '),
);

/** A name as kept: spacing tidied; null when it is not a person's name. */
function asName(raw: string, isSelf: (name: string) => boolean): string | null {
  const name = raw.replace(/\s+/g, ' ').trim();
  const words = name.split(' ');
  // "Thanks Ada": the first word is not a name, the second may be
  while (words.length && NOT_NAMES.has(words[0].replace(/['’]/g, ''))) words.shift();
  if (words.length > 1 && NOT_NAMES.has(words[1].replace(/['’]/g, ''))) words.pop();
  const kept = words.join(' ');
  if (!kept || kept.length < 2 || isSelf(kept)) return null;
  return kept;
}

/** The people the owner's own messages name, once each, in the order first named. */
export function namesInOwnMessages(texts: string[], isSelf: (name: string) => boolean = () => false): Mention[] {
  const found = new Map<string, Mention>();
  for (const text of texts) {
    // A sentence at a time, so a name never runs into the next sentence's first word
    for (const sentence of text.split(/(?<=[.!?\n])\s+/)) {
      for (const match of sentence.matchAll(SAID_BY)) {
        const name = asName(match[1], isSelf);
        if (name && !found.has(name.toLowerCase())) found.set(name.toLowerCase(), { name, cue: match[2] });
      }
      for (const match of sentence.matchAll(SAID_TO)) {
        for (const raw of [match[2], match[3]]) {
          const name = raw ? asName(raw, isSelf) : null;
          if (name && !found.has(name.toLowerCase()))
            found.set(name.toLowerCase(), { name, cue: match[1].toLowerCase() });
        }
      }
    }
  }
  return [...found.values()];
}

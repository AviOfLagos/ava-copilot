import { companionClient } from '../companion/client';
import { createLogger } from '../log';
import type { TwinObserveRequest } from '@src/shared/lib/protocol/twin';

/**
 * The twin's ears and voice in the extension (docs/twin): a WhatsApp chat Ava read is handed to the twin in Ava
 * Brain, which learns from it only while the user has the twin on, and a reply Ava drafts is given how the user
 * writes to that person. Every call here is best effort: with Ava Brain not running, not paired or the twin off,
 * reading and drafting go on exactly as before, and nothing of the chat leaves the extension. Nothing here sends a
 * message.
 */

const logger = createLogger('Twin');

export interface ReadMessage {
  from: 'them' | 'me';
  text: string;
  sender?: string;
  stamp?: string;
}

/** A name as the page writes it, marks that do not show, spacing and case aside. */
const norm = (name: string) =>
  name
    .normalize('NFKC')
    .replace(/[\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g, '')
    .replace(/\ufe0f/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
/** The same, without its emoji: faces and things, flags, skin tones, keycaps and tag marks. */
const bare = (name: string) =>
  norm(
    name.replace(/[\p{Extended_Pictographic}\p{Regional_Indicator}\p{Emoji_Modifier}\u20e3\u{e0020}-\u{e007f}]/gu, ''),
  );

/**
 * Whether a message's sender is the chat's own name, so the chat is one person. The page may show a contact's
 * emoji on their messages and not in the chat's title, so a sender's emoji are let go, but only when the chat's
 * name has none: a chat named with an emoji is compared whole, since a group called "Ada" with a ring after it is not the person
 * "Ada". When in doubt it is a group, which is learned as no one's style.
 */
const same = (sender: string, chat: string) => {
  const shown = norm(chat);
  if (bare(chat) !== shown) return norm(sender) === shown;
  return (bare(sender) || norm(sender)) === shown;
};

interface StampParts {
  a: number;
  b: number;
  c: number;
  hour: number;
  minute: number;
}
type DayOrder = 'ymd' | 'dmy' | 'mdy';
const DAY_MS = 86_400_000;

/** The numbers in "10:15, 29/11/2026" or "9:05 PM, 11/29/2026", or null when it is not such a stamp. */
function stampParts(stamp: string): StampParts | null {
  const date = /(\d{1,4})[./-](\d{1,2})[./-](\d{1,4})/.exec(stamp);
  if (!date) return null;
  const rest = stamp.replace(date[0], '');
  const clock = /(\d{1,2}):(\d{2})(?::\d{2})?\s*([ap])?\.?\s*m?\.?/i.exec(rest);
  if (!clock) return null;
  // Other words beside the time ("afternoon" in another script) would be read as a 24-hour clock: not guessed
  if (/\p{L}/u.test(rest.replace(clock[0], ''))) return null;
  let hour = Number(clock[1]);
  const half = clock[3]?.toLowerCase();
  if (half === 'p' && hour < 12) hour += 12;
  if (half === 'a' && hour === 12) hour = 0;
  const minute = Number(clock[2]);
  if (hour > 23 || minute > 59) return null;
  const [a, b, c] = date.slice(1).map(Number);
  return { a, b, c, hour, minute };
}

function timeIn(parts: StampParts, order: DayOrder): number | null {
  const [year, month, day] =
    order === 'ymd'
      ? [parts.a, parts.b, parts.c]
      : order === 'dmy'
        ? [parts.c, parts.b, parts.a]
        : [parts.c, parts.a, parts.b];
  const full = year < 100 ? 2000 + year : year;
  if (month < 1 || month > 12) return null;
  const time = new Date(full, month - 1, day, parts.hour, parts.minute).getTime();
  const back = new Date(time);
  return back.getMonth() === month - 1 && back.getDate() === day ? time : null;
}

/**
 * The times of the messages of one read, oldest first, or every one null. A page writes all its dates one way, so
 * the order of day and month is settled once for the batch: by a day above 12, by "never from the future", or by
 * the messages being in order. When that leaves two readings, or one stamp cannot be read, none is given a time:
 * a batch half timed would be put in the wrong order by the twin, and pair a message with another day's reply.
 */
export function stampTimes(stamps: readonly (string | undefined)[], now: number): (number | null)[] {
  const none = stamps.map(() => null);
  const parts = stamps.map(stamp => (stamp ? stampParts(stamp) : null));
  if (!parts.length || parts.some(each => each === null)) return none;
  const read = parts as StampParts[];
  const yearFirst = read.filter(each => each.a > 999).length;
  if (yearFirst && yearFirst !== read.length) return none;
  const orders: DayOrder[] = yearFirst ? ['ymd'] : ['dmy', 'mdy'];
  const readings = orders
    .map(order => read.map(each => timeIn(each, order)))
    .filter((times): times is number[] =>
      times.every(
        (time, index) => time !== null && time <= now + DAY_MS && (index === 0 || time >= (times[index - 1] ?? 0)),
      ),
    );
  if (!readings.length) return none;
  // Two readings stand only when they say the same (3/3/2026)
  if (readings.length > 1 && readings[0].some((time, index) => time !== readings[1][index])) return none;
  return readings[0];
}

/** The time of one stamp alone, when it reads only one way. */
export const stampTime = (stamp: string, now: number): number | null => stampTimes([stamp], now)[0];

/**
 * What the twin is told about a chat that was read, or null when the page did not say who sent what: without the
 * senders a group cannot be told from one person, and a group must never be learned as one person.
 *
 * Only messages the page names a sender for are handed over, on both sides. The page names one on typed text and
 * captions only; a photo, a voice note, a sticker or a deleted message has none, and what is read of such a bubble
 * is its time and labels, which must never be learned as something the user wrote.
 */
export function liveChat(chat: string, messages: readonly ReadMessage[], now = Date.now()): TwinObserveRequest | null {
  const name = chat.trim();
  // A bubble that is not handed over still stood in the chat: the message after it says so (`gap`), so the twin
  // never takes two messages for neighbours across a voice note or a photo it was not shown
  const after = new Set<ReadMessage>();
  let skipped = false;
  const kept: ReadMessage[] = [];
  for (const message of messages) {
    if (!message.text.trim() || !message.sender?.trim()) {
      skipped = true;
      continue;
    }
    if (skipped) after.add(message);
    skipped = false;
    kept.push(message);
  }
  const said = kept.slice(-300);
  const theirs = said.filter(message => message.from === 'them');
  if (!name || theirs.length === 0) return null;
  // One person: every message of theirs carries the chat's own name
  const group = theirs.some(message => !same(message.sender ?? '', name));
  const times = stampTimes(
    said.map(message => message.stamp),
    now,
  );
  return {
    platform: 'whatsapp',
    chat: name,
    group,
    messages: said.map((message, index) => ({
      mine: message.from === 'me',
      text: message.text,
      at: times[index],
      ...(group && message.from === 'them' ? { sender: message.sender?.trim() } : {}),
      ...(after.has(message) ? { gap: true } : {}),
    })),
  };
}

// Whether the user has the twin on is asked of Ava Brain, without a word of any chat, before each time something
// read would leave the extension. "On" is never remembered: turned off, the very next read stays here. "Off", or
// Ava Brain away, is remembered a short while, so a chat read with the twin off costs one small local call.
const OFF_FOR_MS = 30_000;
let offUntil = 0;

const markOff = (now: number) => {
  offUntil = now + OFF_FOR_MS;
};

async function twinOn(now: number): Promise<boolean> {
  if (now < offUntil) return false;
  let on = false;
  try {
    on = (await companionClient.twinStatus()).on;
  } catch {
    on = false;
  }
  if (!on) markOff(now);
  return on;
}

// What the other person said last in a chat that was read, when the read ended on their words: what a reply sent
// next is answering. Kept a little while, by the chat's name as the page shows it, and for one reply only.
const ANSWERING_FOR_MS = 30 * 60_000;
const ANSWERING_MAX = 50;
const answering = new Map<string, { text: string; at: number }>();

/** For tests: what this module remembers between calls. */
export function forgetTwinState(): void {
  offUntil = 0;
  answering.clear();
}

/**
 * Hands a chat that was read to the twin, and returns how the user writes to the person in it, as lines for the
 * agent to draft by. null: the twin is off, Ava Brain is away, the page did not say who wrote what, it is a group
 * (a group gets no one person's style), nothing is learned yet, or the user said never to write as them to this
 * person. Never throws.
 */
export async function twinStyleFor(
  chat: string,
  messages: readonly ReadMessage[],
  now = Date.now(),
): Promise<string | null> {
  const key = chat.trim();
  const request = liveChat(chat, messages, now);
  // A read that ended on the other person's typed words is what a reply would answer. Anything else after them (the
  // user's own message, a voice note, a photo) and the next reply answers that, or nothing: it is not paired.
  const end = messages[messages.length - 1];
  const asked =
    request && !request.group && end?.from === 'them' && end.text.trim() && end.sender?.trim() ? end.text : null;
  answering.delete(key);
  if (!request || !(await twinOn(now))) return null;
  void companionClient
    .twinObserve(request)
    .then(reply => {
      if (!reply.on) markOff(now);
    })
    .catch((error: unknown) => {
      // Never the words themselves
      logger.debug('The twin was not told about a chat', (error as Error).name);
    });
  if (request.group) return null;
  if (asked) {
    answering.set(key, { text: asked, at: now });
    while (answering.size > ANSWERING_MAX) answering.delete(answering.keys().next().value as string);
  }
  try {
    const reply = await companionClient.twinGuidance({
      platform: 'whatsapp',
      chat: request.chat,
      incoming: asked?.slice(0, 4000) ?? '',
      // The agent's model is taken to be a cloud one: past replies are then given only where the user allowed it
      cloud: true,
    });
    if (!reply.on) markOff(now);
    return reply.on && reply.text ? reply.text : null;
  } catch {
    return null;
  }
}

/**
 * Tells the twin that a draft now sits in the chat box, before anyone knows what becomes of it. The twin keeps it,
 * and when the chat is read again it compares the draft with what the user really sent: as it was, changed, or
 * their own words. Nothing is learned here, and what the reply answers stays remembered for the send that may follow.
 * Only when the chat was read a little while ago and that read ended on the other person's words.
 */
export async function offerWhatsappDraft(chat: string, offered: string, now = Date.now()): Promise<void> {
  const name = chat.trim();
  const draft = offered.trim();
  const before = answering.get(name);
  if (!name || !draft || !before || now - before.at > ANSWERING_FOR_MS) return;
  if (!(await twinOn(now))) return;
  try {
    const reply = await companionClient.twinRecord({
      platform: 'whatsapp',
      chat: name,
      incoming: before.text.slice(0, 4000),
      offered: draft.slice(0, 4000),
      kind: 'offered',
    });
    if (!reply.on) markOff(now);
  } catch (error) {
    logger.debug('The twin was not told about a draft', (error as Error).name);
  }
}

/**
 * Tells the twin that the user sent a reply as Ava drafted it: a draft they stood behind. The caller says so only
 * when the words in the chat box were the draft as typed and then left it. Told only when the chat was read a little
 * while ago and that read ended on the other person's words, so it is known what was being answered and that it is
 * one person; and once: a second reply is not an answer to the same message. A draft the user changed is never
 * sent by Ava (the gate refuses a changed box), so there is no correction to tell here.
 */
export async function recordWhatsappSend(chat: string, offered: string, now = Date.now()): Promise<void> {
  const name = chat.trim();
  const draft = offered.trim();
  const before = answering.get(name);
  answering.delete(name);
  if (!name || !draft || !before || now - before.at > ANSWERING_FOR_MS) return;
  if (!(await twinOn(now))) return;
  try {
    const reply = await companionClient.twinRecord({
      platform: 'whatsapp',
      chat: name,
      incoming: before.text.slice(0, 4000),
      offered: draft.slice(0, 4000),
      kind: 'used',
      final: draft.slice(0, 4000),
    });
    if (!reply.on) markOff(now);
  } catch (error) {
    logger.debug('The twin was not told about a sent reply', (error as Error).name);
  }
}

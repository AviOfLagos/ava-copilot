import { companionClient } from '../companion/client';
import { createLogger } from '../log';
import type { TwinObserveRequest } from '@src/shared/lib/protocol/twin';

/**
 * The twin's ears and voice in the extension (docs/twin): a WhatsApp chat Ava read is handed to the twin in Ava
 * Brain, which learns from it only while the user has the twin on, and a reply Ava drafts is given how the user
 * writes to that person. Every call here is best effort: with Ava Brain not running, not paired or the twin off,
 * reading and drafting go on exactly as before. Nothing here sends a message.
 */

const logger = createLogger('Twin');

export interface ReadMessage {
  from: 'them' | 'me';
  text: string;
  sender?: string;
  stamp?: string;
}

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/**
 * The time a stamp means ("10:15, 29/11/2026", "9:05 PM, 11/29/2026"), or null when it cannot be told: no stamp,
 * or a date that reads two ways (3/4/2026). A message is never from the future, which settles some of those.
 */
export function stampTime(stamp: string, now: number): number | null {
  const date = /(\d{1,4})[./-](\d{1,2})[./-](\d{1,4})/.exec(stamp);
  const clock = /(\d{1,2}):(\d{2})(?::\d{2})?\s*([ap])?\.?\s*m?\.?/i.exec(stamp.replace(date?.[0] ?? '', ''));
  if (!date || !clock) return null;
  let hour = Number(clock[1]);
  const half = clock[3]?.toLowerCase();
  if (half === 'p' && hour < 12) hour += 12;
  if (half === 'a' && hour === 12) hour = 0;
  const minute = Number(clock[2]);
  if (hour > 23 || minute > 59) return null;
  const [a, b, c] = date.slice(1).map(Number);
  const at = (year: number, month: number, day: number) => {
    const time = new Date(year, month - 1, day, hour, minute).getTime();
    const back = new Date(time);
    return back.getMonth() === month - 1 && back.getDate() === day ? time : null;
  };
  if (a > 999) return at(a, b, c);
  const year = c < 100 ? 2000 + c : c;
  const readings = [b <= 12 ? at(year, b, a) : null, a <= 12 && a !== b ? at(year, a, b) : null].filter(
    (time): time is number => time !== null && time <= now + 86_400_000,
  );
  return readings.length === 1 ? readings[0] : null;
}

/**
 * What the twin is told about a chat that was read, or null when the page did not say who sent what: without the
 * senders a group cannot be told from one person, and a group must never be learned as one person.
 */
export function liveChat(chat: string, messages: readonly ReadMessage[], now = Date.now()): TwinObserveRequest | null {
  const name = chat.trim();
  const said = messages.filter(message => message.text.trim());
  const theirs = said.filter(message => message.from === 'them');
  if (!name || theirs.length === 0) return null;
  if (theirs.some(message => !message.sender?.trim())) return null;
  // One person: every message of theirs carries the chat's own name
  const group = theirs.some(message => !same(message.sender ?? '', name));
  return {
    platform: 'whatsapp',
    chat: name,
    group,
    messages: said.slice(-300).map(message => ({
      mine: message.from === 'me',
      text: message.text,
      at: message.stamp ? stampTime(message.stamp, now) : null,
      ...(group && message.from === 'them' ? { sender: message.sender?.trim() } : {}),
    })),
  };
}

/** Hands a chat that was read to the twin. Never throws, never waits on the caller's path. */
export async function observeWhatsappChat(chat: string, messages: readonly ReadMessage[]): Promise<void> {
  const request = liveChat(chat, messages);
  if (!request) return;
  try {
    await companionClient.twinObserve(request);
  } catch (error) {
    // Ava Brain not running or not paired is the usual case: nothing to say, and never the words themselves
    logger.debug('The twin was not told about a chat', (error as Error).name);
  }
}

/**
 * How the user writes to the person in this chat, as lines for the agent to draft by, or null (twin off, nothing
 * learned, a person the user said never to write as, or Ava Brain away).
 */
export async function twinStyleFor(chat: string, messages: readonly ReadMessage[]): Promise<string | null> {
  const name = chat.trim();
  if (!name) return null;
  const last = [...messages].reverse().find(message => message.from === 'them' && message.text.trim());
  try {
    const reply = await companionClient.twinGuidance({
      platform: 'whatsapp',
      chat: name,
      incoming: last?.text.slice(0, 4000) ?? '',
      // The agent's model is taken to be a cloud one: past replies are then given only where the user allowed it
      cloud: true,
    });
    return reply.on && reply.text ? reply.text : null;
  } catch {
    return null;
  }
}

/** Tells the twin a reply Ava drafted was sent as it was: one more example of what the user stands behind. */
export async function recordWhatsappSend(chat: string, message: string): Promise<void> {
  const name = chat.trim();
  if (!name || !message.trim()) return;
  try {
    await companionClient.twinRecord({
      platform: 'whatsapp',
      chat: name,
      incoming: '',
      offered: message.slice(0, 4000),
      kind: 'used',
      final: message.slice(0, 4000),
    });
  } catch (error) {
    logger.debug('The twin was not told about a sent reply', (error as Error).name);
  }
}

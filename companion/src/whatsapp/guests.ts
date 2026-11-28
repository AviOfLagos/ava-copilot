import { createHash, randomInt } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { WHATSAPP_GUEST_NAME_MAX, WHATSAPP_GUESTS_MAX, WHATSAPP_JOIN_CODES_MAX, WHATSAPP_TEXT_MAX } from '@protocol';
import type { WhatsAppGuest, WhatsAppGuestMessage, WhatsAppJoinCode } from '@protocol';
import { fail } from '../errors';

/**
 * People the owner lets talk to Ava (#205). Someone becomes a guest only by sending, in a chat of their own, one of
 * his join codes and nothing else; everyone else is dropped without a word. A guest's words wait in a queue of
 * their own, apart from his, so nothing a guest says can reach his chats, tools or data. Guests get words back
 * and nothing else, at most GUEST_REPLIES_PER_HOUR an hour each.
 */

export const GUESTS_FILE = 'whatsapp-guests.json';
export const GUEST_REPLIES_PER_HOUR = 10;
// What a guest may send in an hour before the rest is dropped (it would cost him model calls)
export const GUEST_MESSAGES_PER_HOUR = 20;
const GUEST_QUEUE_MAX = 50;
const QUEUE_TTL_MS = 24 * 60 * 60_000;
const HOUR_MS = 60 * 60_000;
const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
// A code he types himself must be at least this long, so it is not guessed
export const JOIN_CODE_MIN = 6;
const JOIN_CODE = /^[\p{L}\p{N}][\p{L}\p{N} _-]{4,38}[\p{L}\p{N}]$/u;

interface SavedGuest {
  id: string;
  chatId: string;
  name: string;
  joinedAt: number;
  paused: boolean;
  lastInAt: number | null;
  inAt: number[];
  repliedAt: number[];
}

interface SavedCode {
  code: string;
  until: number | null;
  singleUse: boolean;
  uses: number;
}

interface Stored {
  guests: SavedGuest[];
  codes: SavedCode[];
  queue: (WhatsAppGuestMessage & { chatId: string })[];
}

const idOf = (chatId: string) => `g_${createHash('sha256').update(chatId).digest('hex').slice(0, 16)}`;
// A code as typed: case, spaces and dashes at the ends do not matter
const normal = (code: string) => code.trim().replace(/\s+/g, ' ').toUpperCase();

/** A name the guest chose: printable, one line, short; their number's last digits when there is none. */
export function guestName(name: string | null | undefined, chatId: string): string {
  const clean = (name ?? '')
    .normalize('NFKC')
    .replace(/[\p{C}\p{Zl}\p{Zp}]/gu, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, WHATSAPP_GUEST_NAME_MAX);
  if (clean) return clean;
  const digits = chatId.split('@')[0].replace(/\D/g, '');
  return digits ? `Guest …${digits.slice(-4)}` : 'Guest';
}

export class Guests {
  private stored: Stored = { guests: [], codes: [], queue: [] };

  constructor(
    private readonly dataDir: string,
    private readonly now: () => number = Date.now,
  ) {
    this.load();
  }

  private file() {
    return join(this.dataDir, GUESTS_FILE);
  }

  private load(): void {
    try {
      const parsed = JSON.parse(readFileSync(this.file(), 'utf8')) as Partial<Stored>;
      this.stored = {
        guests: Array.isArray(parsed.guests) ? parsed.guests.filter(item => typeof item?.chatId === 'string') : [],
        codes: Array.isArray(parsed.codes) ? parsed.codes.filter(item => typeof item?.code === 'string') : [],
        queue: Array.isArray(parsed.queue) ? parsed.queue.filter(item => typeof item?.chatId === 'string') : [],
      };
    } catch {
      this.stored = { guests: [], codes: [], queue: [] };
    }
  }

  private save(): void {
    writeFileSync(this.file(), JSON.stringify(this.stored), { mode: 0o600 });
  }

  /** Everything forgotten: another WhatsApp account was linked. */
  clear(): void {
    this.stored = { guests: [], codes: [], queue: [] };
    this.save();
  }

  // ── His side: codes and guests ──

  codes(): WhatsAppJoinCode[] {
    this.dropExpiredCodes();
    return this.stored.codes.map(({ code, until, singleUse, uses }) => ({ code, until, singleUse, uses }));
  }

  /** A new code: his own words when he typed some, else one made here ("JOIN-7K2MQX9P"). */
  createCode(options: { code?: string; hours?: number; singleUse?: boolean }): WhatsAppJoinCode[] {
    this.dropExpiredCodes();
    if (this.stored.codes.length >= WHATSAPP_JOIN_CODES_MAX) {
      fail('invalid', `At most ${WHATSAPP_JOIN_CODES_MAX} join codes at once. Revoke one first.`);
    }
    let code: string;
    if (options.code?.trim()) {
      code = normal(options.code);
      if (!JOIN_CODE.test(code)) {
        fail('invalid', `A join code is ${JOIN_CODE_MIN} to 40 letters, digits, spaces or dashes.`);
      }
      if (/^AVA-/i.test(code)) fail('invalid', 'A join code cannot start with AVA-: those connect your own phone.');
    } else {
      do {
        code = `JOIN-${Array.from({ length: 8 }, () => CODE_ALPHABET[randomInt(CODE_ALPHABET.length)]).join('')}`;
      } while (this.stored.codes.some(item => item.code === code));
    }
    if (this.stored.codes.some(item => item.code === code)) fail('invalid', 'That code exists already.');
    const until = options.hours ? this.now() + options.hours * HOUR_MS : null;
    this.stored.codes = [...this.stored.codes, { code, until, singleUse: options.singleUse ?? false, uses: 0 }];
    this.save();
    return this.codes();
  }

  revokeCode(code: string): WhatsAppJoinCode[] {
    this.stored.codes = this.stored.codes.filter(item => item.code !== normal(code));
    this.save();
    return this.codes();
  }

  private dropExpiredCodes(): void {
    const live = this.stored.codes.filter(item => item.until === null || item.until > this.now());
    if (live.length !== this.stored.codes.length) {
      this.stored.codes = live;
      this.save();
    }
  }

  list(): WhatsAppGuest[] {
    return this.stored.guests.map(({ id, name, joinedAt, paused, lastInAt }) => ({
      id,
      name,
      joinedAt,
      paused,
      lastInAt,
    }));
  }

  /** Pause, resume or remove a guest, by id. */
  manage(action: 'pause' | 'resume' | 'remove', guestId: string): WhatsAppGuest[] {
    const guest = this.stored.guests.find(item => item.id === guestId);
    if (!guest) fail('not_found', 'There is no guest with that id.');
    if (action === 'remove') {
      this.stored.guests = this.stored.guests.filter(item => item !== guest);
      this.stored.queue = this.stored.queue.filter(item => item.guestId !== guestId);
    } else {
      guest.paused = action === 'pause';
      if (guest.paused) this.stored.queue = this.stored.queue.filter(item => item.guestId !== guestId);
    }
    this.save();
    return this.list();
  }

  /** A chat that became his own (his number changed): never a guest's too. */
  forgetChat(chatId: string): void {
    const guest = this.stored.guests.find(item => item.chatId === chatId);
    if (guest) this.manage('remove', guest.id);
  }

  // ── Their side ──

  /** The guest writing in this chat, paused or not; null for anyone else. */
  of(chatId: string): SavedGuest | null {
    return this.stored.guests.find(item => item.chatId === chatId) ?? null;
  }

  chatOf(guestId: string): string | null {
    return this.stored.guests.find(item => item.id === guestId && !item.paused)?.chatId ?? null;
  }

  /**
   * Someone who is not a guest sent words: they become one when the words are exactly a live code, and the new
   * guest comes back; null otherwise (and the message is dropped without a word).
   */
  join(chatId: string, body: string, name: string | null | undefined): SavedGuest | null {
    this.dropExpiredCodes();
    const typed = normal(body);
    const code = this.stored.codes.find(item => item.code === typed);
    if (!code || this.stored.guests.length >= WHATSAPP_GUESTS_MAX) return null;
    code.uses += 1;
    if (code.singleUse) this.stored.codes = this.stored.codes.filter(item => item !== code);
    const guest: SavedGuest = {
      id: idOf(chatId),
      chatId,
      name: guestName(name, chatId),
      joinedAt: this.now(),
      paused: false,
      lastInAt: this.now(),
      inAt: [],
      repliedAt: [],
    };
    this.stored.guests = [...this.stored.guests, guest];
    this.save();
    return guest;
  }

  /** A guest's words for the extension; false when they were dropped (paused, or too many this hour). */
  take(guest: SavedGuest, id: string, text: string): boolean {
    if (guest.paused) return false;
    const since = this.now() - HOUR_MS;
    guest.inAt = guest.inAt.filter(at => at > since);
    if (guest.inAt.length >= GUEST_MESSAGES_PER_HOUR) return false;
    guest.inAt.push(this.now());
    guest.lastInAt = this.now();
    const words = text.trim().slice(0, WHATSAPP_TEXT_MAX);
    if (!words) return false;
    this.dropOld();
    this.stored.queue = [
      ...this.stored.queue,
      { id: id.slice(0, 200), guestId: guest.id, name: guest.name, text: words, at: this.now(), chatId: guest.chatId },
    ].slice(-GUEST_QUEUE_MAX);
    this.save();
    return true;
  }

  pull(): WhatsAppGuestMessage[] {
    this.dropOld();
    return this.stored.queue.map(({ id, guestId, name, text, at }) => ({ id, guestId, name, text, at }));
  }

  ack(ids: string[]): void {
    const done = new Set(ids);
    this.stored.queue = this.stored.queue.filter(item => !done.has(item.id));
    this.save();
  }

  private dropOld(): void {
    const since = this.now() - QUEUE_TTL_MS;
    this.stored.queue = this.stored.queue.filter(item => item.at > since);
  }

  /** May Ava answer this guest now? Throws when the guest is gone, paused, or had their replies this hour. */
  replyChat(guestId: string): string {
    const guest = this.stored.guests.find(item => item.id === guestId);
    if (!guest || guest.paused) fail('forbidden', 'That guest is paused or was removed.');
    const since = this.now() - HOUR_MS;
    guest.repliedAt = guest.repliedAt.filter(at => at > since);
    if (guest.repliedAt.length >= GUEST_REPLIES_PER_HOUR) {
      fail('rate_limit', `Ava has answered this guest ${GUEST_REPLIES_PER_HOUR} times in the last hour.`, {
        retryAfterMs: guest.repliedAt[0] + HOUR_MS - this.now(),
      });
    }
    return guest.chatId;
  }

  replied(guestId: string): void {
    const guest = this.stored.guests.find(item => item.id === guestId);
    if (!guest) return;
    guest.repliedAt = [...guest.repliedAt, this.now()];
    this.save();
  }
}

import { createHash } from 'node:crypto';
import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { WHATSAPP_GROUP_NAME_MAX, WHATSAPP_TEXT_MAX } from '@protocol';
import type { WhatsAppGroup, WhatsAppGroupDay, WhatsAppGroupMessage } from '@protocol';
import { fail } from '../errors';
import { guestName } from './guests';

/**
 * WhatsApp groups (#20). Ava reads only the groups he turned on in the WhatsApp settings, and answers there only
 * when someone @mentions her or replies to one of her messages. No one in a group can instruct her: their words
 * wait in a queue of their own and are answered with words only. Of everything else said in a group, counts are
 * kept (messages, people who wrote, questions, the hour), never the words or who said them.
 */

export const GROUPS_FILE = 'whatsapp-groups.json';
// Answers per group in an hour, and for all groups together (never from his own hour)
export const GROUP_REPLIES_PER_HOUR = 6;
export const GROUP_SENDS_PER_HOUR = 30;
// Mentions taken per group in an hour; the rest are counted, not answered
export const GROUP_MENTIONS_PER_HOUR = 20;
const QUEUE_MAX = 50;
const QUEUE_TTL_MS = 6 * 60 * 60_000;
const HOUR_MS = 60 * 60_000;
const DAYS_KEPT = 35;
const DAYS_SHOWN = 7;
const ACTIVE_MAX = 2000;
const OWN_MAX = 50;
const SEEN_MAX = 500;
const GROUPS_MAX = 200;

interface SavedDay extends Omit<WhatsAppGroupDay, 'active'> {
  // Short hashes of who wrote, only to count them
  active: string[];
}

interface SavedGroup {
  id: string;
  chatId: string;
  name: string;
  size: number;
  on: boolean;
  lastInAt: number | null;
  days: SavedDay[];
  // Her own messages in it, by id, to know a reply to her
  own: string[];
  mentionsAt: number[];
  repliedAt: number[];
}

interface Stored {
  groups: SavedGroup[];
  queue: (WhatsAppGroupMessage & { chatId: string })[];
  seen: string[];
  sentAt: number[];
}

const empty = (): Stored => ({ groups: [], queue: [], seen: [], sentAt: [] });
const nums = (value: unknown) => (Array.isArray(value) ? value.filter(item => typeof item === 'number') : []);
const strings = (value: unknown) => (Array.isArray(value) ? value.filter(item => typeof item === 'string') : []);
const idOf = (chatId: string) => `w_${createHash('sha256').update(chatId).digest('hex').slice(0, 16)}`;
const short = (value: string) => createHash('sha256').update(value).digest('hex').slice(0, 12);
const pad = (n: number) => String(n).padStart(2, '0');
const dayOf = (at: number) => {
  const date = new Date(at);
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
};
const nameOf = (name: string) => Array.from(name.trim()).slice(0, WHATSAPP_GROUP_NAME_MAX).join('');

/** Their words with the @mentions of Ava taken out ("@12345 what time is it" → "what time is it"). */
export function withoutMentions(text: string): string {
  return text
    .replace(/@\d{5,20}\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export class GroupBook {
  private stored: Stored = empty();

  constructor(
    private readonly dataDir: string,
    private readonly now: () => number = Date.now,
  ) {
    this.load();
  }

  private file() {
    return join(this.dataDir, GROUPS_FILE);
  }

  private load(): void {
    try {
      const parsed = JSON.parse(readFileSync(this.file(), 'utf8')) as Partial<Stored>;
      const groups = Array.isArray(parsed.groups) ? parsed.groups : [];
      this.stored = {
        groups: groups
          .filter(item => item && typeof item.chatId === 'string' && typeof item.id === 'string')
          .map(item => ({
            id: item.id,
            chatId: item.chatId,
            name: typeof item.name === 'string' ? item.name : '',
            size: typeof item.size === 'number' ? item.size : 0,
            on: item.on === true,
            lastInAt: typeof item.lastInAt === 'number' ? item.lastInAt : null,
            days: Array.isArray(item.days) ? item.days.filter(day => typeof day?.day === 'string') : [],
            own: strings(item.own),
            mentionsAt: nums(item.mentionsAt),
            repliedAt: nums(item.repliedAt),
          })),
        queue: Array.isArray(parsed.queue) ? parsed.queue.filter(item => typeof item?.chatId === 'string') : [],
        seen: strings(parsed.seen),
        sentAt: nums(parsed.sentAt),
      };
    } catch {
      this.stored = empty();
    }
  }

  private save(): void {
    const temp = `${this.file()}.${process.pid}.tmp`;
    writeFileSync(temp, JSON.stringify(this.stored), { mode: 0o600 });
    renameSync(temp, this.file());
  }

  clear(): void {
    this.stored = empty();
    this.save();
  }

  /** The groups WhatsApp says this number is in now; a group it left is forgotten with its counts. */
  sync(groups: { chatId: string; name: string; size: number }[]): void {
    const known = new Map(this.stored.groups.map(group => [group.chatId, group]));
    this.stored.groups = groups.slice(0, GROUPS_MAX).map(group => {
      const kept = known.get(group.chatId);
      const name = nameOf(group.name) || kept?.name || 'Group';
      return kept
        ? { ...kept, name, size: group.size }
        : {
            id: idOf(group.chatId),
            chatId: group.chatId,
            name,
            size: group.size,
            on: false,
            lastInAt: null,
            days: [],
            own: [],
            mentionsAt: [],
            repliedAt: [],
          };
    });
    const live = new Set(this.stored.groups.map(group => group.chatId));
    this.stored.queue = this.stored.queue.filter(item => live.has(item.chatId));
    this.save();
  }

  list(): WhatsAppGroup[] {
    return this.stored.groups.map(group => ({
      id: group.id,
      name: group.name,
      size: group.size,
      on: group.on,
      lastInAt: group.lastInAt,
      days: group.on
        ? group.days.slice(-DAYS_SHOWN).map(({ active, ...day }) => ({ ...day, active: active.length }))
        : [],
    }));
  }

  /** On, or off (which forgets its counts and anything waiting from it). */
  set(groupId: string, on: boolean): WhatsAppGroup[] {
    const group = this.stored.groups.find(item => item.id === groupId);
    if (!group) fail('not_found', 'There is no group with that id. Look again: Ava may have left it.');
    group.on = on;
    if (!on) {
      group.days = [];
      this.stored.queue = this.stored.queue.filter(item => item.groupId !== groupId);
    }
    this.save();
    return this.list();
  }

  /** A group he turned on, by its WhatsApp id; null for any other. */
  onOf(chatId: string): SavedGroup | null {
    const group = this.stored.groups.find(item => item.chatId === chatId);
    return group?.on ? group : null;
  }

  /**
   * One message in a group he turned on: counted, and when it asks Ava (`toAva`), kept for an answer. Returns
   * whether it was kept.
   */
  take(
    group: SavedGroup,
    message: {
      id: string;
      text: string;
      sender: string;
      senderName: string | null | undefined;
      quotedId: string | null;
    },
    toAva: boolean,
  ): boolean {
    if (this.stored.seen.includes(message.id)) return false;
    this.stored.seen = [...this.stored.seen, message.id].slice(-SEEN_MAX);
    const at = this.now();
    group.lastInAt = at;
    const day = this.today(group, at);
    day.messages += 1;
    day.hours[new Date(at).getHours()] += 1;
    const who = short(message.sender);
    if (!day.active.includes(who) && day.active.length < ACTIVE_MAX) day.active.push(who);
    if (message.text.trim().endsWith('?')) day.questions += 1;
    const asked = toAva || (message.quotedId !== null && group.own.includes(message.quotedId));
    let kept = false;
    if (asked) {
      day.mentions += 1;
      const since = at - HOUR_MS;
      group.mentionsAt = group.mentionsAt.filter(item => item > since);
      const words = withoutMentions(message.text).slice(0, WHATSAPP_TEXT_MAX);
      if (words && group.mentionsAt.length < GROUP_MENTIONS_PER_HOUR) {
        group.mentionsAt.push(at);
        this.stored.queue = [
          ...this.stored.queue.filter(item => item.at > at - QUEUE_TTL_MS),
          {
            id: message.id.slice(0, 200),
            groupId: group.id,
            group: group.name,
            name: guestName(message.senderName, message.sender),
            text: words,
            at,
            chatId: group.chatId,
          },
        ].slice(-QUEUE_MAX);
        kept = true;
      }
    }
    this.save();
    return kept;
  }

  private today(group: SavedGroup, at: number): SavedDay {
    const key = dayOf(at);
    let day = group.days.at(-1);
    if (day?.day !== key) {
      day = { day: key, messages: 0, active: [], questions: 0, mentions: 0, answered: 0, hours: Array(24).fill(0) };
      group.days = [...group.days, day].slice(-DAYS_KEPT);
    }
    return day;
  }

  pull(): WhatsAppGroupMessage[] {
    const since = this.now() - QUEUE_TTL_MS;
    this.stored.queue = this.stored.queue.filter(item => item.at > since);
    return this.stored.queue.map(({ id, groupId, group, name, text, at }) => ({ id, groupId, group, name, text, at }));
  }

  ack(ids: string[]): void {
    const done = new Set(ids);
    this.stored.queue = this.stored.queue.filter(item => !done.has(item.id));
    this.save();
  }

  /** The group an answer may go to now; throws when it is off, gone, or had its answers this hour. */
  replyChat(groupId: string): string {
    const group = this.stored.groups.find(item => item.id === groupId);
    if (!group?.on) fail('forbidden', 'That group is off, or Ava is no longer in it.');
    const since = this.now() - HOUR_MS;
    group.repliedAt = group.repliedAt.filter(at => at > since);
    this.stored.sentAt = this.stored.sentAt.filter(at => at > since);
    if (group.repliedAt.length >= GROUP_REPLIES_PER_HOUR || this.stored.sentAt.length >= GROUP_SENDS_PER_HOUR) {
      const oldest = Math.min(group.repliedAt[0] ?? Infinity, this.stored.sentAt[0] ?? Infinity);
      fail('rate_limit', 'Ava has answered in groups as often as she may this hour.', {
        retryAfterMs: oldest + HOUR_MS - this.now(),
      });
    }
    return group.chatId;
  }

  /** Her answer went out: counted, and kept by id so a reply to it reaches her. */
  sent(groupId: string, messageId: string | null): void {
    const group = this.stored.groups.find(item => item.id === groupId);
    if (!group) return;
    group.repliedAt = [...group.repliedAt, this.now()];
    this.stored.sentAt = [...this.stored.sentAt, this.now()];
    if (messageId) group.own = [...group.own, messageId].slice(-OWN_MAX);
    this.today(group, this.now()).answered += 1;
    this.save();
  }
}

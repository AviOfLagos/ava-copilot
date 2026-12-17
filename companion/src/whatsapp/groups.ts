import { createHash, randomBytes } from 'node:crypto';
import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { WHATSAPP_GROUP_NAME_MAX, WHATSAPP_TEXT_MAX } from '@protocol';
import type { WhatsAppGroup, WhatsAppGroupDay, WhatsAppGroupMessage, WhatsAppGroupMode } from '@protocol';
import { fail } from '../errors';
import { findByName, inQuietHours } from './group-rules';
import type { AskedBy } from './group-rules';
import { guestName } from './guests';
import { setAsideUnreadable } from '../data/set-aside';

/**
 * WhatsApp groups (#20). Ava reads only the groups he turned on, and answers there only when someone asks her
 * (an @mention, her name, a reply to her), or, in a group he set to answer people, anyone, within the group's own
 * limits and quiet hours. No one in a group can instruct her: their words wait in a queue of their own and are
 * answered with words only. Of everything else said in a group, counts are kept (messages, people who wrote,
 * questions, the hour), never the words or who said them. Each group belongs to a workspace he confirmed, or to
 * General (none) until he does; only a confirmed one's knowledge is used there.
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

// A day's counts; who wrote is only ever a number here (the people themselves are held in memory, today only)
type SavedDay = WhatsAppGroupDay;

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
  // Messages that asked her, by id: an answer goes only to one of these
  // `addressed` false: taken only because the group answered people (refused once it is quiet again)
  asked: { id: string; at: number; addressed?: boolean }[];
  mode: WhatsAppGroupMode;
  workspaceId: string | null;
  workspaceConfirmed: boolean;
  repliesPerHour: number;
  quietStart: string | null;
  quietEnd: string | null;
}

const CLOCK = /^([01]\d|2[0-3]):[0-5]\d$/;
const clockOf = (value: unknown) => (typeof value === 'string' && CLOCK.test(value) ? value : null);
const settingsOf = (item: Partial<SavedGroup>) => ({
  mode: item.mode === 'answer' ? ('answer' as const) : ('quiet' as const),
  workspaceId: typeof item.workspaceId === 'string' && item.workspaceId ? item.workspaceId : null,
  workspaceConfirmed: item.workspaceConfirmed === true,
  repliesPerHour:
    typeof item.repliesPerHour === 'number' && item.repliesPerHour >= 1 && item.repliesPerHour <= 30
      ? Math.round(item.repliesPerHour)
      : GROUP_REPLIES_PER_HOUR,
  quietStart: clockOf(item.quietStart),
  quietEnd: clockOf(item.quietEnd),
});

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
// Who wrote today, salted afresh each time Ava Brain starts and never written down: only counted
const SALT = randomBytes(16);
const short = (value: string) => createHash('sha256').update(SALT).update(value).digest('hex').slice(0, 16);
const count = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) ? Math.max(0, value) : 0);
const dayFrom = (value: Partial<SavedDay> & { active?: unknown }): SavedDay => ({
  day: String(value.day),
  messages: count(value.messages),
  // Older files kept a list: only its length is kept now
  active: Array.isArray(value.active) ? value.active.length : count(value.active),
  questions: count(value.questions),
  mentions: count(value.mentions),
  answered: count(value.answered),
  joins: count(value.joins),
  leaves: count(value.leaves),
  hours: Array.isArray(value.hours) && value.hours.length === 24 ? value.hours.map(count) : Array<number>(24).fill(0),
});
const SAVE_AFTER_MS = 2000;
const ASKED_MAX = 50;
const LIST_FOR_MS = 60_000;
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
  private readonly people = new Map<string, { day: string; seen: Set<string> }>();
  private saveTimer: ReturnType<typeof setTimeout> | null = null;
  private listedAt = 0;
  // Groups just left: WhatsApp may still list one for a moment, and it must not come back
  private readonly left = new Map<string, number>();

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
            days: Array.isArray(item.days) ? item.days.filter(day => typeof day?.day === 'string').map(dayFrom) : [],
            own: strings(item.own),
            mentionsAt: nums(item.mentionsAt),
            repliedAt: nums(item.repliedAt),
            asked: Array.isArray(item.asked)
              ? item.asked.filter(entry => typeof entry?.id === 'string' && typeof entry.at === 'number')
              : [],
            ...settingsOf(item),
          })),
        queue: Array.isArray(parsed.queue) ? parsed.queue.filter(item => typeof item?.chatId === 'string') : [],
        seen: strings(parsed.seen),
        sentAt: nums(parsed.sentAt),
      };
    } catch (error) {
      setAsideUnreadable(this.file(), error);
      this.stored = empty();
    }
  }

  /** Counting a message saves a moment later, so a busy group is not a write per message. */
  private saveSoon(): void {
    if (this.saveTimer) return;
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      this.save();
    }, SAVE_AFTER_MS);
    this.saveTimer.unref?.();
  }

  private save(): void {
    if (this.saveTimer) {
      clearTimeout(this.saveTimer);
      this.saveTimer = null;
    }
    const temp = `${this.file()}.${process.pid}.tmp`;
    writeFileSync(temp, JSON.stringify(this.stored), { mode: 0o600 });
    renameSync(temp, this.file());
  }

  clear(): void {
    this.stored = empty();
    this.people.clear();
    this.listedAt = 0;
    this.save();
  }

  /**
   * The groups WhatsApp says this number is in now; a group it left is forgotten with its counts. `guess` suggests
   * a workspace for a group with none (never confirmed: it stays in General until he says).
   */
  sync(groups: { chatId: string; name: string; size: number }[], guess?: (name: string) => string | null): void {
    // An empty answer is more likely WhatsApp not ready than every group left at once
    if (!groups.length && this.stored.groups.length) return;
    this.listedAt = this.now();
    const known = new Map(this.stored.groups.map(group => [group.chatId, group]));
    for (const [chatId, at] of this.left) if (at < this.now() - 10 * 60_000) this.left.delete(chatId);
    groups = groups.filter(group => !this.left.has(group.chatId));
    // Groups that are on come first, so one is never dropped past the cap and comes back off
    const ordered = [...groups].sort(
      (a, b) => Number(known.get(b.chatId)?.on ?? false) - Number(known.get(a.chatId)?.on ?? false),
    );
    this.stored.groups = ordered.slice(0, GROUPS_MAX).map(group => {
      const kept = known.get(group.chatId);
      const name = nameOf(group.name) || kept?.name || 'Group';
      const suggested = (current: SavedGroup | undefined) =>
        current?.workspaceConfirmed ? current.workspaceId : (guess?.(name) ?? current?.workspaceId ?? null);
      return kept
        ? { ...kept, name, size: group.size, workspaceId: suggested(kept) }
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
            asked: [],
            ...settingsOf({}),
            workspaceId: suggested(undefined),
          };
    });
    const live = new Set(this.stored.groups.map(group => group.chatId));
    this.stored.queue = this.stored.queue.filter(item => live.has(item.chatId));
    this.save();
  }

  /** Whether the list was fetched from WhatsApp in the last minute. */
  fresh(): boolean {
    return this.now() - this.listedAt < LIST_FOR_MS;
  }

  list(): WhatsAppGroup[] {
    return this.stored.groups.map(group => ({
      id: group.id,
      name: group.name,
      size: group.size,
      on: group.on,
      lastInAt: group.on ? group.lastInAt : null,
      days: group.on ? group.days.slice(-DAYS_SHOWN).map(day => ({ ...day, hours: [...day.hours] })) : [],
      mode: group.mode,
      workspaceId: group.workspaceId,
      workspaceConfirmed: group.workspaceConfirmed,
      repliesPerHour: group.repliesPerHour,
      quietStart: group.quietStart,
      quietEnd: group.quietEnd,
    }));
  }

  private byId(groupId: string): SavedGroup {
    const group = this.stored.groups.find(item => item.id === groupId);
    if (!group) fail('not_found', 'There is no group with that id. Look again: Ava may have left it.');
    return group;
  }

  /** The groups a name he said may mean, best first. */
  find(query: string): WhatsAppGroup[] {
    const ids = new Set(findByName(this.stored.groups, query).map(group => group.id));
    const listed = this.list().filter(group => ids.has(group.id));
    const order = [...ids];
    return listed.sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id));
  }

  /** Quiet (answers only who asks her) or answering people. Back to quiet drops what waited unasked. */
  setMode(groupId: string, mode: WhatsAppGroupMode): WhatsAppGroup[] {
    const group = this.byId(groupId);
    group.mode = mode;
    if (mode === 'quiet') {
      this.stored.queue = this.stored.queue.filter(item => item.groupId !== groupId || item.addressed !== false);
    }
    this.save();
    return this.list();
  }

  /** The workspace he chose for it (confirmed), or null: General. */
  setWorkspace(groupId: string, workspaceId: string | null): WhatsAppGroup[] {
    const group = this.byId(groupId);
    group.workspaceId = workspaceId;
    group.workspaceConfirmed = workspaceId !== null;
    this.save();
    return this.list();
  }

  /** Its answers in an hour and its quiet hours (both clocks, or neither). */
  setLimits(
    groupId: string,
    limits: { repliesPerHour?: number; quietStart?: string | null; quietEnd?: string | null },
  ): WhatsAppGroup[] {
    const group = this.byId(groupId);
    if (limits.repliesPerHour !== undefined) {
      if (!Number.isInteger(limits.repliesPerHour) || limits.repliesPerHour < 1 || limits.repliesPerHour > 30) {
        fail('invalid', 'A group may get 1 to 30 answers an hour.');
      }
      group.repliesPerHour = limits.repliesPerHour;
    }
    if (limits.quietStart !== undefined || limits.quietEnd !== undefined) {
      const start = limits.quietStart ?? null;
      const end = limits.quietEnd ?? null;
      if ((start === null) !== (end === null) || (start && !CLOCK.test(start)) || (end && !CLOCK.test(end))) {
        fail('invalid', 'Quiet hours are two times like 22:00 and 07:00, or none.');
      }
      group.quietStart = start;
      group.quietEnd = end;
    }
    this.save();
    return this.list();
  }

  /** On, or off (which forgets its counts and anything waiting from it, and goes back to quiet). */
  set(groupId: string, on: boolean): WhatsAppGroup[] {
    const group = this.byId(groupId);
    group.on = on;
    if (!on) {
      group.days = [];
      group.own = [];
      group.mentionsAt = [];
      group.repliedAt = [];
      group.asked = [];
      group.lastInAt = null;
      group.mode = 'quiet';
      this.people.delete(group.id);
      this.stored.queue = this.stored.queue.filter(item => item.groupId !== groupId);
    }
    this.save();
    return this.list();
  }

  /** A group he turned on, by its WhatsApp id; null for any other. */
  /** People added to or leaving a group that is on: counted for the day, nothing about them kept. */
  memberChange(chatId: string, action: string, count: number): void {
    const group = this.onOf(chatId);
    if (!group || (action !== 'add' && action !== 'remove')) return;
    const day = this.today(group, this.now());
    if (action === 'add') day.joins += Math.min(count, 1000);
    else day.leaves += Math.min(count, 1000);
    this.saveSoon();
  }

  /** Any group Ava's number is in, on or off, by its id (for his own changes from the settings). */
  chatOfAny(groupId: string): string {
    const group = this.stored.groups.find(item => item.id === groupId);
    if (!group) fail('not_found', 'There is no group with that id. Look again: Ava may have left it.');
    return group.chatId;
  }

  /** The list is fetched again on the next look (Ava joined or left one). */
  stale(): void {
    this.listedAt = 0;
  }

  /** Ava left a group: everything of it goes. */
  forget(chatId: string): void {
    const group = this.stored.groups.find(item => item.chatId === chatId);
    if (!group) return;
    this.stored.groups = this.stored.groups.filter(item => item !== group);
    this.left.set(chatId, this.now());
    this.stored.queue = this.stored.queue.filter(item => item.chatId !== chatId);
    this.people.delete(group.id);
    this.save();
  }

  onOf(chatId: string): SavedGroup | null {
    const group = this.stored.groups.find(item => item.chatId === chatId);
    return group?.on ? group : null;
  }

  /**
   * One message in a group he turned on: counted, and kept for an answer when it asks Ava (`asked`: an @mention or
   * her name; a reply to one of her messages here is found here), or when the group answers people. Nothing is kept
   * in the group's quiet hours. Returns whether it was kept.
   */
  take(
    group: SavedGroup,
    message: {
      id: string;
      text: string;
      sender: string;
      senderName: string | null | undefined;
      quotedId: string | null;
      // His own message, on his own account: answered only when it asks her, never by the group's mode
      fromOwner?: boolean;
    },
    asked: AskedBy | null,
  ): boolean {
    if (this.stored.seen.includes(message.id)) return false;
    this.stored.seen = [...this.stored.seen, message.id].slice(-SEEN_MAX);
    const at = this.now();
    group.lastInAt = at;
    const day = this.today(group, at);
    day.messages += 1;
    day.hours[new Date(at).getHours()] += 1;
    let people = this.people.get(group.id);
    if (people?.day !== day.day) {
      people = { day: day.day, seen: new Set() };
      this.people.set(group.id, people);
    }
    const who = short(message.sender);
    if (!people.seen.has(who) && people.seen.size < ACTIVE_MAX) {
      people.seen.add(who);
      day.active += 1;
    }
    if (message.text.trim().endsWith('?')) day.questions += 1;
    const addressed = asked !== null || (message.quotedId !== null && group.own.includes(message.quotedId));
    const wanted = addressed || (group.mode === 'answer' && !message.fromOwner && message.text.trim().length > 0);
    let kept = false;
    if (addressed) day.mentions += 1;
    if (wanted && !inQuietHours(at, group.quietStart, group.quietEnd)) {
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
            name: guestName(message.senderName, message.sender, 'Someone'),
            text: words,
            at,
            addressed,
            mode: group.mode,
            // Only a workspace he confirmed: an unconfirmed guess is General
            workspaceId: group.workspaceConfirmed ? group.workspaceId : null,
            chatId: group.chatId,
          },
        ].slice(-QUEUE_MAX);
        group.asked = [
          ...group.asked.filter(item => item.at > at - QUEUE_TTL_MS),
          { id: message.id, at, addressed },
        ].slice(-ASKED_MAX);
        kept = true;
      }
    }
    if (kept) this.save();
    else this.saveSoon();
    return kept;
  }

  private today(group: SavedGroup, at: number): SavedDay {
    const key = dayOf(at);
    let day = group.days.at(-1);
    if (day?.day !== key) {
      day = {
        day: key,
        messages: 0,
        active: 0,
        questions: 0,
        mentions: 0,
        answered: 0,
        joins: 0,
        leaves: 0,
        hours: Array(24).fill(0),
      };
      group.days = [...group.days, day].slice(-DAYS_KEPT);
    }
    return day;
  }

  pull(): WhatsAppGroupMessage[] {
    const since = this.now() - QUEUE_TTL_MS;
    this.stored.queue = this.stored.queue.filter(item => item.at > since);
    return this.stored.queue.map(({ id, groupId, group, name, text, at, addressed, mode, workspaceId }) => ({
      id,
      groupId,
      group,
      name,
      text,
      at,
      addressed: addressed !== false,
      mode: mode ?? 'quiet',
      workspaceId: workspaceId ?? null,
    }));
  }

  ack(ids: string[]): void {
    const done = new Set(ids);
    this.stored.queue = this.stored.queue.filter(item => !done.has(item.id));
    this.save();
  }

  /**
   * The group an answer may go to now, its slot this hour taken at once (so answers at the same moment cannot pass
   * the limit together; `release` gives it back when the send fails). Throws when the group is off or gone, when
   * `replyTo` is no message there that asked her lately, or when its answers this hour are used up.
   */
  replyChat(groupId: string, replyTo: string): string {
    const group = this.stored.groups.find(item => item.id === groupId);
    if (!group?.on) fail('forbidden', 'That group is off, or Ava is no longer in it.');
    if (inQuietHours(this.now(), group.quietStart, group.quietEnd)) {
      fail('forbidden', 'It is quiet hours in that group: Ava answers no one there now.');
    }
    // A message taken only because the group answered people is answered only while it still does
    const entry = group.asked.find(item => item.id === replyTo && item.at > this.now() - QUEUE_TTL_MS);
    if (!entry || (entry.addressed === false && group.mode !== 'answer')) {
      fail('forbidden', 'Ava answers in a group only a message that asked her.');
    }
    const since = this.now() - HOUR_MS;
    group.repliedAt = group.repliedAt.filter(at => at > since);
    this.stored.sentAt = this.stored.sentAt.filter(at => at > since);
    if (group.repliedAt.length >= group.repliesPerHour || this.stored.sentAt.length >= GROUP_SENDS_PER_HOUR) {
      const oldest = Math.min(group.repliedAt[0] ?? Infinity, this.stored.sentAt[0] ?? Infinity);
      fail('rate_limit', 'Ava has answered in groups as often as she may this hour.', {
        retryAfterMs: oldest + HOUR_MS - this.now(),
      });
    }
    group.repliedAt.push(this.now());
    this.stored.sentAt.push(this.now());
    this.save();
    return group.chatId;
  }

  /** A send that did not go out gives its slot back. */
  release(groupId: string): void {
    const group = this.stored.groups.find(item => item.id === groupId);
    group?.repliedAt.pop();
    this.stored.sentAt.pop();
    this.save();
  }

  /** Her answer went out: kept by id so a reply to it reaches her, and counted for the day. */
  sent(groupId: string, messageId: string | null): void {
    const group = this.stored.groups.find(item => item.id === groupId);
    if (!group) return;
    if (messageId) group.own = [...group.own, messageId].slice(-OWN_MAX);
    this.today(group, this.now()).answered += 1;
    this.save();
  }
}

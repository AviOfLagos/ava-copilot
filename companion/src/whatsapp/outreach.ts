import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { WHATSAPP_TEXT_MAX } from '@protocol';
import type { WhatsAppContact, WhatsAppOutreachMessage } from '@protocol';
import { fail } from '../errors';
import { guestName } from './guests';
import { setAsideUnreadable } from '../data/set-aside';

/**
 * People Ava writes to on the owner's say-so (#206). The extension decides whether a message may go (his click, or a
 * rule he made for that person); this keeps the rest: who is who in his phonebook, who asked her to stop, how much
 * she sends, and what they write back, for a few days, so it reaches him. She never answers them herself.
 */

export const OUTREACH_FILE = 'whatsapp-outreach.json';
// All of them together, on top of his own hourly limit: a wrong loop cannot write to a crowd
export const OUTREACH_SENDS_PER_HOUR = 20;
// What they write back reaches him for this long after her last message to them
export const RELAY_MS = 3 * 24 * 60 * 60_000;
// What one person may send in an hour before the rest is dropped (each relay costs him a model call)
export const RELAY_PER_HOUR = 10;
const CONTACTS_KEPT = 5000;
const PEOPLE_KEPT = 500;
const QUEUE_MAX = 50;
const QUEUE_TTL_MS = 24 * 60 * 60_000;
const SEEN_KEPT = 300;
const HOUR_MS = 60 * 60_000;
const FIND_MAX = 8;

// "stop", "unsubscribe", "please stop messaging me", "pare", "停止": she writes to them no more
const STOP_ALONE =
  /^[\s\p{P}]*(please\s+)?(stop|stop it|unsubscribe( me)?|opt[\s-]?out|remove me|leave me alone|parar|pare|chega|停止|退订|别发了|不要再发)(\s+please)?[\s\p{P}]*$/iu;
const STOP_ASKED = [
  /\b(stop|quit|don[’']?t|do not|never)\s+(messag|text|writ|contact|whatsapp|send|spam)\w*(\s+(me|us)\b|\s+\w+\s+me\b)/iu,
  /\b(remove|unsubscribe)\s+me\b/i,
  /\b(pare|para|parem)\s+de\s+(me\s+)?(mandar|enviar|escrever)/i,
  /(不要|别|請勿|请勿)(再)?(給我|给我)?(發|发)(訊息|信息|消息)?/u,
];

/** Whether their words ask Ava to stop writing to them. Errs toward stopping. */
export const asksToStop = (text: string) =>
  STOP_ALONE.test(text.trim()) || STOP_ASKED.some(pattern => pattern.test(text.slice(0, 600)));

interface SavedPerson {
  number: string;
  name: string;
  lastSentAt: number | null;
  stopped: boolean;
  inAt: number[];
}

interface Stored {
  // His phonebook as WhatsApp gave it: the names he saved, never the name someone picked for themselves
  contacts: { number: string; name: string }[];
  people: SavedPerson[];
  queue: WhatsAppOutreachMessage[];
  seen: string[];
  sentAt: number[];
}

const empty = (): Stored => ({ contacts: [], people: [], queue: [], seen: [], sentAt: [] });
const nums = (value: unknown) => (Array.isArray(value) ? value.filter(item => typeof item === 'number') : []);
const fold = (text: string) => text.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/\s+/g, ' ').trim();
const isNumber = (value: unknown): value is string => typeof value === 'string' && /^[1-9]\d{7,14}$/.test(value);

/** Digits of a number someone typed ("+234 801 234 5678"), or null when it is not one. */
export function numberIn(text: string): string | null {
  if (!/^[\s+()\-.\d]+$/.test(text)) return null;
  const digits = text.replace(/\D/g, '');
  // A local number ("0803…") has no country code: WhatsApp would read it as someone else's
  return isNumber(digits) ? digits : null;
}

export class Outreach {
  private stored: Stored = empty();

  constructor(
    private readonly dataDir: string,
    private readonly now: () => number = Date.now,
  ) {
    this.load();
  }

  private file() {
    return join(this.dataDir, OUTREACH_FILE);
  }

  private load(): void {
    try {
      const parsed = JSON.parse(readFileSync(this.file(), 'utf8')) as Partial<Stored>;
      const list = <T>(value: unknown, ok: (item: T) => boolean): T[] =>
        Array.isArray(value) ? (value as T[]).filter(item => item && ok(item)) : [];
      this.stored = {
        contacts: list<Stored['contacts'][number]>(
          parsed.contacts,
          item => isNumber(item.number) && typeof item.name === 'string',
        ),
        people: list<SavedPerson>(parsed.people, item => isNumber(item.number)).map(item => ({
          number: item.number,
          name: guestName(item.name, `${item.number}@c.us`),
          lastSentAt: typeof item.lastSentAt === 'number' ? item.lastSentAt : null,
          stopped: item.stopped === true,
          inAt: nums(item.inAt),
        })),
        queue: list<WhatsAppOutreachMessage>(
          parsed.queue,
          item =>
            isNumber(item.number) &&
            typeof item.id === 'string' &&
            item.id.length <= 200 &&
            typeof item.name === 'string' &&
            typeof item.text === 'string' &&
            typeof item.at === 'number',
        ),
        seen: list<string>(parsed.seen, item => typeof item === 'string'),
        sentAt: nums(parsed.sentAt),
      };
    } catch (error) {
      setAsideUnreadable(this.file(), error);
      this.stored = empty();
    }
  }

  private save(): void {
    const tmp = `${this.file()}.tmp`;
    writeFileSync(tmp, JSON.stringify(this.stored), { mode: 0o600 });
    renameSync(tmp, this.file());
  }

  /** Names from his phonebook, as WhatsApp sends them on linking and when he edits one. */
  learn(contacts: { number: string; name: string }[]): void {
    const byNumber = new Map(this.stored.contacts.map(contact => [contact.number, contact]));
    let changed = false;
    for (const contact of contacts) {
      const name = guestName(contact.name, '', ' ').trim();
      if (!isNumber(contact.number) || !name) continue;
      if (byNumber.get(contact.number)?.name === name) continue;
      byNumber.delete(contact.number);
      byNumber.set(contact.number, { number: contact.number, name });
      changed = true;
    }
    if (!changed) return;
    this.stored.contacts = [...byNumber.values()].slice(-CONTACTS_KEPT);
    this.save();
  }

  private person(number: string): SavedPerson | undefined {
    return this.stored.people.find(person => person.number === number);
  }

  private shown(number: string, name: string): WhatsAppContact {
    const person = this.person(number);
    return {
      name: person?.name ?? name,
      number,
      stopped: person?.stopped ?? false,
      lastSentAt: person?.lastSentAt ?? null,
    };
  }

  /** Who a name (or a number) is: whole-name matches first, then names that start with it, then any word of it. */
  find(query: string): WhatsAppContact[] {
    const number = numberIn(query);
    if (number) {
      const known = this.stored.contacts.find(contact => contact.number === number);
      return [this.shown(number, known?.name ?? `+${number}`)];
    }
    const wanted = fold(query);
    if (!wanted) return [];
    const rank = (name: string) => {
      const folded = fold(name);
      if (folded === wanted) return 0;
      if (folded.startsWith(`${wanted} `) || folded.startsWith(wanted)) return 1;
      if (folded.split(' ').includes(wanted)) return 2;
      return folded.includes(wanted) ? 3 : null;
    };
    const named = [...this.stored.contacts, ...this.stored.people];
    const seen = new Set<string>();
    return named
      .map(item => ({ item, rank: rank(item.name) }))
      .filter((match): match is { item: { number: string; name: string }; rank: number } => match.rank !== null)
      .sort((a, b) => a.rank - b.rank)
      .filter(({ item }) => !seen.has(item.number) && Boolean(seen.add(item.number)))
      .slice(0, FIND_MAX)
      .map(({ item }) => this.shown(item.number, item.name));
  }

  private recent(times: number[]): number[] {
    return times.filter(at => at > this.now() - HOUR_MS);
  }

  /** Throws when Ava may not write to them now: they asked her to stop, or she wrote to too many this hour. */
  check(number: string): void {
    if (this.person(number)?.stopped) fail('forbidden', 'They asked Ava to stop writing to them.');
    const recent = this.recent(this.stored.sentAt);
    if (recent.length >= OUTREACH_SENDS_PER_HOUR) {
      fail('rate_limit', `Ava has written to ${OUTREACH_SENDS_PER_HOUR} people in the last hour.`, {
        retryAfterMs: recent[0] + HOUR_MS - this.now(),
      });
    }
  }

  /** A message went to them: what they write back reaches him for the next few days. */
  sent(number: string, name: string): WhatsAppContact {
    const known = this.person(number);
    const person: SavedPerson = known ?? { number, name, lastSentAt: null, stopped: false, inAt: [] };
    person.name = guestName(name, `${number}@c.us`);
    person.lastSentAt = this.now();
    this.stored.people = [...this.stored.people.filter(item => item !== person), person].slice(-PEOPLE_KEPT);
    this.stored.sentAt = [...this.recent(this.stored.sentAt), this.now()];
    this.save();
    return this.shown(number, person.name);
  }

  /**
   * Someone Ava has written to and who has not asked her to stop; null for anyone else. Their "stop" counts whenever it
   * comes; their other words reach him only within RELAY_MS of her last message (see `take`).
   */
  relayOf(number: string | null): SavedPerson | null {
    if (!number) return null;
    const person = this.person(number);
    return person && !person.stopped && person.lastSentAt !== null ? person : null;
  }

  /**
   * What they wrote: 'stop' when they asked her to stop (she never writes to them again), 'kept' when it waits for
   * him, 'dropped' for a repeat or past the hour's share.
   */
  take(
    person: SavedPerson,
    id: string,
    text: string,
    at = this.now(),
    options: { relay?: boolean } = {},
  ): 'stop' | 'kept' | 'dropped' {
    if (this.stored.seen.includes(id)) return 'dropped';
    this.stored.seen = [...this.stored.seen, id].slice(-SEEN_KEPT);
    if (asksToStop(text)) {
      person.stopped = true;
      this.stored.queue = this.stored.queue.filter(item => item.number !== person.number);
      this.save();
      return 'stop';
    }
    person.inAt = this.recent(person.inAt);
    const late = person.lastSentAt === null || this.now() - person.lastSentAt > RELAY_MS;
    if (options.relay === false || late || person.inAt.length >= RELAY_PER_HOUR || !text.trim()) {
      this.save();
      return 'dropped';
    }
    person.inAt.push(this.now());
    const kept = { id, number: person.number, name: person.name, text: text.slice(0, WHATSAPP_TEXT_MAX), at };
    this.stored.queue = [...this.fresh(), kept].slice(-QUEUE_MAX);
    this.save();
    return 'kept';
  }

  private fresh(): WhatsAppOutreachMessage[] {
    return this.stored.queue.filter(item => item.at > this.now() - QUEUE_TTL_MS);
  }

  pull(): WhatsAppOutreachMessage[] {
    return this.fresh();
  }

  ack(ids: string[]): void {
    const taken = new Set(ids);
    const queue = this.stored.queue.filter(item => !taken.has(item.id));
    if (queue.length === this.stored.queue.length) return;
    this.stored.queue = queue;
    this.save();
  }

  /** Unlinked: his phonebook and everyone's words go; who asked to stop stays asked. */
  clear(): void {
    this.stored = { ...empty(), people: this.stored.people.filter(person => person.stopped) };
    this.save();
  }
}

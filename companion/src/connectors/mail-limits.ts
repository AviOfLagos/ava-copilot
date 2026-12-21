import { createHash } from 'node:crypto';
import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { isEmail, isPersonalMailbox, MAIL_NEW_PEOPLE_PER_DAY, MAIL_STOP_WHYS, mailAddress, sendsMail } from '@protocol';
import { setAsideUnreadable } from '../data/set-aside';
import { fail } from '../errors';

export { isMailConnector, sendsMail } from '@protocol';

/**
 * An agent's email limits (#79, docs/growth-team.md Part 12), kept here because every NexMail call, from Ava's own
 * agents and helpers and from the extension's, goes through ConnectorHub.call. Plain code, no model, and only for a
 * call an agent makes: what Avi sends himself is his.
 *
 * - One do-not-write list, shared by every agent and product: an address on it is refused.
 * - A sender's agents reach at most MAIL_NEW_PEOPLE_PER_DAY new people a day; a new person at a personal mailbox
 *   (gmail.com, icloud.com…) is refused, since outreach goes to work addresses.
 * - The sender is the product's address when the caller names one: a different `from` is refused.
 * - A reply names who it goes to, so the list can be checked.
 * - A send without a do-once key gets one made from what it sends, so a retried batch sends once.
 */

export const MAIL_LIMITS_FILE = 'mail-limits.json';
const PEOPLE_KEPT = 20_000;
const STOPPED_KEPT = 20_000;
const RECIPIENT_ARGS = ['to', 'cc', 'bcc'] as const;
const KEY_ARGS = ['idempotency_key', 'idempotencyKey'];

/** A send's places: `went` once it may have gone, `release` when it surely did not. */
export interface MailAdmission {
  went: () => void;
  release: () => void;
}

export type StopWhy = (typeof MAIL_STOP_WHYS)[number];

/** Who makes a call: an agent's run or a helper in Ava, or an agent's chat in the extension. */
export interface MailCaller {
  agent: string;
  // The only address its agent may send from (the product profile's), when known
  sender?: string | null;
}

interface Person {
  address: string;
  sender: string;
  firstAt: number;
}

interface Stopped {
  address: string;
  why: StopWhy;
  at: number;
}

interface Stored {
  people: Person[];
  stopped: Stopped[];
}

const empty = (): Stored => ({ people: [], stopped: [] });
const WHYS: readonly StopWhy[] = MAIL_STOP_WHYS;

function addresses(value: unknown): string[] | null {
  if (value === undefined || value === null) return [];
  const list = typeof value === 'string' ? value.split(/[,;]/) : Array.isArray(value) ? value : null;
  if (!list) return null;
  const out: string[] = [];
  for (const item of list) {
    if (typeof item !== 'string') return null;
    if (item.trim()) out.push(item);
  }
  return out;
}

/** A key a retry of the same send gets again: who sends, which tool, and every argument. */
function onceKeyFor(caller: MailCaller, tool: string, args: Record<string, unknown>): string {
  const sorted = (value: unknown): unknown =>
    Array.isArray(value)
      ? value.map(sorted)
      : value && typeof value === 'object'
        ? Object.fromEntries(
            Object.keys(value as Record<string, unknown>)
              .sort()
              .map(key => [key, sorted((value as Record<string, unknown>)[key])]),
          )
        : value;
  const text = JSON.stringify([caller.agent, tool, sorted(args)]);
  return `ava-${createHash('sha256').update(text).digest('hex').slice(0, 40)}`;
}

export class MailLimits {
  private stored: Stored = empty();
  // The file is there but could not be read just now: agents send nothing, so the list is never written over
  private unreadable = false;
  // People whose places sends still in flight hold: how many sends, and whether one of them went
  private open = new Map<Person, { sends: number; went: boolean }>();

  constructor(
    // Without a folder (tests) the lists live in memory only
    private readonly dataDir: string | null,
    private readonly now: () => number = Date.now,
  ) {
    this.load();
  }

  private file(): string | null {
    return this.dataDir ? join(this.dataDir, MAIL_LIMITS_FILE) : null;
  }

  private load(): void {
    const file = this.file();
    if (!file) return;
    try {
      const parsed = (JSON.parse(readFileSync(file, 'utf8')) ?? {}) as Partial<Stored>;
      if (typeof parsed !== 'object') throw new SyntaxError('not an object');
      const list = <T>(value: unknown, ok: (item: T) => boolean): T[] =>
        Array.isArray(value) ? (value as T[]).filter(item => item && typeof item === 'object' && ok(item)) : [];
      this.stored = {
        people: list<Person>(
          parsed.people,
          item =>
            typeof item.address === 'string' && typeof item.sender === 'string' && typeof item.firstAt === 'number',
        ),
        stopped: list<Stopped>(
          parsed.stopped,
          item => typeof item.address === 'string' && WHYS.includes(item.why) && typeof item.at === 'number',
        ),
      };
    } catch (error) {
      // Not there yet: an empty list. Not JSON: set aside, then empty. Anything else: kept as it is, and refused
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
      if (error instanceof SyntaxError) {
        setAsideUnreadable(file, error);
        return;
      }
      this.unreadable = true;
    }
  }

  private readable(): void {
    if (this.unreadable) this.load();
    if (this.unreadable) {
      fail(
        'unavailable',
        'Ava could not read the do-not-write list just now, so no agent sends email. Try again soon.',
      );
    }
  }

  /** Saves, or puts the change back and throws: what is kept and what is on disk stay the same. */
  private saveOr(undo: () => void): void {
    try {
      this.save();
    } catch (error) {
      undo();
      throw error;
    }
  }

  private save(): void {
    const file = this.file();
    if (!file) return;
    const tmp = `${file}.tmp`;
    writeFileSync(tmp, JSON.stringify(this.stored), { mode: 0o600 });
    renameSync(tmp, file);
  }

  private startOfDay(): number {
    const date = new Date(this.now());
    date.setHours(0, 0, 0, 0);
    return date.getTime();
  }

  /** Why no agent writes to this address, or null. */
  stoppedWhy(address: string): StopWhy | null {
    const wanted = mailAddress(address);
    return this.stored.stopped.find(item => item.address === wanted)?.why ?? null;
  }

  /** A reply, an unsubscribe, a bounce or his say-so: no agent writes to the address again. */
  stop(address: string, why: StopWhy): string {
    const wanted = mailAddress(address);
    if (!isEmail(wanted)) fail('invalid', `"${address.slice(0, 80)}" is not an email address.`);
    this.stopAll([{ address: wanted, why, at: this.now() }]);
    return `${wanted} is on the do-not-write list. No agent emails it again.`;
  }

  /** Several at once (the browser's list): addresses that are not ones are skipped. Returns how many were new. */
  stopAll(stops: readonly Stopped[]): number {
    this.readable();
    const have = new Set(this.stored.stopped.map(item => item.address));
    const fresh: Stopped[] = [];
    for (const stop of stops) {
      const address = mailAddress(stop.address);
      if (!isEmail(address) || have.has(address)) continue;
      have.add(address);
      fresh.push({ address, why: stop.why, at: stop.at });
    }
    if (!fresh.length) return 0;
    const before = this.stored.stopped;
    this.stored.stopped = [...before, ...fresh].slice(-STOPPED_KEPT);
    this.saveOr(() => void (this.stored.stopped = before));
    return fresh.length;
  }

  /** New people a product sender (an address), or an agent (`agent:<id>`, as given), emailed today. */
  newToday(sender: string): number {
    return this.countToday(sender.startsWith('agent:') ? sender : mailAddress(sender));
  }

  // The key exactly as admit stores it: never normalised a second time
  private countToday(key: string): number {
    const from = this.startOfDay();
    return this.stored.people.filter(item => item.sender === key && item.firstAt >= from).length;
  }

  /**
   * Checks an agent's send before it goes, and fills in what it may (the product's sender, a do-once key) in `args`.
   * Throws in plain words when it may not go. New people take their places for the day at once, so two sends at the
   * same time cannot pass the limit together; `release` gives them back when the send surely did not happen.
   */
  admit(
    caller: MailCaller,
    tool: string,
    args: Record<string, unknown>,
    schema?: { properties?: Record<string, unknown> } | null,
    // Only checks and fills in `args` (for the card he is shown first): takes no place
    options: { dry?: boolean } = {},
  ): MailAdmission {
    const nothing: MailAdmission = { went: () => {}, release: () => {} };
    if (!sendsMail(tool)) return nothing;
    this.readable();

    const product = caller.sender ? mailAddress(caller.sender) : '';
    if (args.from !== undefined && typeof args.from !== 'string') fail('invalid', '`from` must be one address.');
    const given = typeof args.from === 'string' && args.from.trim() ? mailAddress(args.from) : '';
    if (product && given && given !== product) {
      fail('forbidden', `An agent sends from the product's address, ${product}, and nothing else.`);
    }
    if (product && !given) args.from = product;
    // Counted per product sender; with none known, per agent, so moving between mailboxes gives no more people
    const sender = product || `agent:${caller.agent}`;

    if (tool.startsWith('reply') && args.to === undefined) {
      fail('invalid', 'An agent names who its reply goes to, in `to`, so the do-not-write list can be checked.');
    }
    const recipients: string[] = [];
    for (const name of RECIPIENT_ARGS) {
      const list = addresses(args[name]);
      if (!list) fail('invalid', `\`${name}\` must be a list of email addresses.`);
      recipients.push(...list!);
    }
    const unique = [...new Set(recipients.map(mailAddress))];
    for (const address of unique) {
      if (!isEmail(address)) fail('invalid', `"${address.slice(0, 80)}" is not an email address.`);
      const why = this.stoppedWhy(address);
      if (why) fail('forbidden', `${address} asked not to be written to (${why}); no agent emails it again.`);
    }

    const known = new Set(this.stored.people.filter(item => item.sender === sender).map(item => item.address));
    const fresh = unique.filter(address => !known.has(address));
    const personal = fresh.find(isPersonalMailbox);
    if (personal) {
      fail(
        'forbidden',
        `${personal.split('@')[1]} is a personal mailbox. An agent writes to new people at work addresses only; Avi can send it himself.`,
      );
    }
    const today = this.countToday(sender);
    if (fresh.length && today + fresh.length > MAIL_NEW_PEOPLE_PER_DAY) {
      fail(
        'quota',
        `At most ${MAIL_NEW_PEOPLE_PER_DAY} new people a day from ${product || 'one agent'}; ${today} had their first email today, so ${fresh.length} more would pass it. The rest wait for tomorrow.`,
      );
    }

    // Do once: a retry of the same send carries the same key, so NexMail sends it once
    const properties = schema?.properties ?? {};
    const keyArg = KEY_ARGS.find(name => name in properties);
    if (keyArg && args[keyArg] === undefined) args[keyArg] = onceKeyFor(caller, tool, args);

    if (options.dry) return nothing;
    // People another send in flight just took: this send holds them too, so a failed first send cannot free them
    const shared = this.stored.people.filter(
      item => item.sender === sender && unique.includes(item.address) && this.open.has(item),
    );
    const at = this.now();
    const added = fresh.map(address => ({ address, sender, firstAt: at }));
    if (added.length) {
      const before = this.stored.people;
      this.stored.people = [...before, ...added].slice(-PEOPLE_KEPT);
      this.saveOr(() => void (this.stored.people = before));
    }
    const held = [...added, ...shared];
    for (const item of held) {
      const state = this.open.get(item) ?? { sends: 0, went: false };
      state.sends += 1;
      this.open.set(item, state);
    }
    let settled = false;
    const settle = (went: boolean) => {
      if (settled) return;
      settled = true;
      const freed: Person[] = [];
      for (const item of held) {
        const state = this.open.get(item);
        if (!state) continue;
        state.sends -= 1;
        state.went ||= went;
        if (state.sends > 0) continue;
        this.open.delete(item);
        if (!state.went) freed.push(item);
      }
      if (!freed.length) return;
      this.stored.people = this.stored.people.filter(item => !freed.includes(item));
      try {
        this.save();
      } catch {
        // Kept in memory as freed; the next save writes it
      }
    };
    return { went: () => settle(true), release: () => settle(false) };
  }
}

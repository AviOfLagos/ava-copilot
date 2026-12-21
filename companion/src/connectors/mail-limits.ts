import { createHash } from 'node:crypto';
import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { isEmail, isPersonalMailbox, MAIL_NEW_PEOPLE_PER_DAY, mailAddress, sendsMail } from '@protocol';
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

export type StopWhy = 'reply' | 'unsubscribe' | 'bounce' | 'asked';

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
const WHYS: readonly StopWhy[] = ['reply', 'unsubscribe', 'bounce', 'asked'];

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
      const parsed = JSON.parse(readFileSync(file, 'utf8')) as Partial<Stored>;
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
      setAsideUnreadable(file, error);
      this.stored = empty();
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
    if (!this.stoppedWhy(wanted)) {
      this.stored.stopped = [...this.stored.stopped, { address: wanted, why, at: this.now() }].slice(-STOPPED_KEPT);
      this.save();
    }
    return `${wanted} is on the do-not-write list. No agent emails it again.`;
  }

  /** New people a sender's agents emailed today. */
  newToday(sender: string): number {
    const from = this.startOfDay();
    const key = mailAddress(sender);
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
  ): { release: () => void } {
    const nothing = { release: () => {} };
    if (!sendsMail(tool)) return nothing;

    const product = caller.sender ? mailAddress(caller.sender) : '';
    if (args.from !== undefined && typeof args.from !== 'string') fail('invalid', '`from` must be one address.');
    const given = typeof args.from === 'string' && args.from.trim() ? mailAddress(args.from) : '';
    if (product && given && given !== product) {
      fail('forbidden', `An agent sends from the product's address, ${product}, and nothing else.`);
    }
    if (product && !given) args.from = product;
    const sender = product || given || 'default';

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
    const today = this.newToday(sender);
    if (fresh.length && today + fresh.length > MAIL_NEW_PEOPLE_PER_DAY) {
      fail(
        'quota',
        `At most ${MAIL_NEW_PEOPLE_PER_DAY} new people a day from ${sender === 'default' ? 'one sender' : sender}; ${today} had their first email today, so ${fresh.length} more would pass it. The rest wait for tomorrow.`,
      );
    }

    // Do once: a retry of the same send carries the same key, so NexMail sends it once
    const properties = schema?.properties ?? {};
    const keyArg = KEY_ARGS.find(name => name in properties);
    if (keyArg && args[keyArg] === undefined) args[keyArg] = onceKeyFor(caller, tool, args);

    if (!fresh.length) return nothing;
    const at = this.now();
    const added = fresh.map(address => ({ address, sender, firstAt: at }));
    this.stored.people = [...this.stored.people, ...added].slice(-PEOPLE_KEPT);
    this.save();
    return {
      release: () => {
        this.stored.people = this.stored.people.filter(item => !added.includes(item));
        this.save();
      },
    };
  }
}

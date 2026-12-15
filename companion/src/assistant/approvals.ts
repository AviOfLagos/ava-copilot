import type { AskCardView } from '@protocol';
import { words } from '../permissions/card';
import { randomBytes, randomInt } from 'node:crypto';

/**
 * Approvals for Ava Brain's own tools that send (docs/desktop-app.md §7.4, D7b). Every send asks, every time, in the
 * place the request came from: the window's chat or his WhatsApp. The ask names the action and carries a 4-digit code
 * that expires; only his reply "YES <code>" in that same conversation approves, and only that request. A bare "yes"
 * approves nothing, and nothing an outsider sends can reach here (WhatsApp hands over his own chat's words only).
 * Widening access (a new person, a rule, a key) is never approved here: that is his click in the window. The one
 * exception, which he asked for: Ava may propose watching a WhatsApp group of his, or answering people in one
 * (assistant/group-tools.ts), and his "YES <code>" here approves it, for that group only.
 */

export const APPROVAL_MS = 10 * 60_000;
const WAITING_MAX = 10;
// A helper's requests: this many per chat, each for a day at most
export const PARKED_MAX = 3;
export const PARKED_MS = 24 * 60 * 60_000;
export const HELPER_TITLE_MAX = 40;
// Wrong codes in the conversation before its ask is dropped: four digits are not guessed
export const WRONG_CODES_MAX = 3;

interface Waiting {
  // The kept record's id (docs/agent-ui/spec.md §3.1)
  id: string;
  code: string;
  conversation: string;
  action: string;
  until: number;
  card: AskCardView | null;
  // The ask's words show its inputs whole: an older window's card, drawn from the words, may then offer "always"
  whole: boolean;
  // His words with a no, or with a yes ("Add note"), for the step's result
  denied: ((note: string) => void) | null;
  noted: ((note: string) => void) | null;
  // A helper's request, which may wait a day
  parked: boolean;
  // His "Allow for this job" on the kept card: what to remember until the answer ends (null: not offered)
  job: (() => void) | null;
  // What "Always" would cover when less than the whole tool
  alwaysScope: string | null;
  // His "Always allow" on the window's card: what to remember (null: the card offers only Allow once and Deny)
  always: (() => void) | null;
  resolve: (approved: boolean) => void;
}

/** An ask as the window's card shows it (docs/desktop-chat-parity.md). */
export interface PendingAsk {
  code: string;
  action: string;
  until: number;
  canAlways: boolean;
}

export type Decision = 'once' | 'job' | 'always' | 'deny';

/** Why an ask could not be put to him (the hourly limit, WhatsApp not linked): not his "no". */
export class AskFailed extends Error {}

/** How an ask ended, for its kept record. */
export type AskOutcome =
  | { status: 'answered'; via: 'window' | 'typed-code'; choice: 'once' | 'job' | 'always'; note?: string }
  | { status: 'denied'; via: 'window' | 'typed-code'; choice: 'deny' | 'wrong-codes'; note?: string }
  | { status: 'expired' }
  | { status: 'withdrawn' };

/** Keeps each ask and what became of it, so its card outlives the window (interactions/store.ts). */
/** Who asked, when it was not the chat itself: one of its helpers, named in quotes on the card. */
export interface AskOrigin {
  kind: 'helper';
  id: string;
  title: string;
}

export interface AskRecorder {
  opened(ask: {
    id: string;
    conversation: string;
    action: string;
    code: string;
    canAlways: boolean;
    canJob: boolean;
    alwaysScope: string | null;
    card: AskCardView | null;
    // A helper of the chat asked, not the chat itself (docs/agent-ui/spec.md §3.4)
    origin: AskOrigin | null;
    createdAt: number;
    expiresAt: number;
  }): void;
  settled(id: string, outcome: AskOutcome): void;
}

export interface ApprovalsDeps {
  // Puts the ask in front of him, where the conversation is
  tell: (conversation: string, text: string) => Promise<void>;
  now?: () => number;
  code?: () => string;
  id?: () => string;
  record?: AskRecorder;
}

// "YES 4821", "yes 4821.", "Yes, 4821" — the code is what counts
const YES = /^\s*yes[\s,.:!-]*(\d{4})\s*[.!]?\s*$/i;
const NO = /^\s*no[\s,.:!-]*(\d{4})\s*[.!]?\s*$/i;

export class Approvals {
  private readonly waiting = new Map<string, Waiting>();
  // Wrong codes typed in a conversation while something waits there: three close all of its asks
  private readonly wrong = new Map<string, number>();
  // Codes that ran out lately, by conversation, so "YES 4821" late is told so rather than taken as a new message
  private expired: { conversation: string; code: string; at: number }[] = [];
  private readonly now: () => number;
  private readonly code: () => string;
  private readonly id: () => string;

  constructor(private readonly deps: ApprovalsDeps) {
    this.now = deps.now ?? Date.now;
    this.code = deps.code ?? (() => String(randomInt(0, 10_000)).padStart(4, '0'));
    this.id = deps.id ?? (() => `int_${randomBytes(10).toString('hex')}`);
  }

  /**
   * Asks him; true only on his "YES <code>" in this conversation before it expires (at `deadline` at the latest, the
   * end of the turn that asked) or the turn stops. Throws AskFailed when the ask could not reach him.
   */
  async ask(
    conversation: string,
    action: string,
    signal: AbortSignal,
    deadline = Infinity,
    options: {
      always?: () => void;
      job?: () => void;
      denied?: (note: string) => void;
      noted?: (note: string) => void;
      alwaysScope?: string | null;
      card?: AskCardView;
      wordsCut?: boolean;
      origin?: AskOrigin;
      // How long it may wait when that is not the usual ten minutes (a helper's request: a day)
      waitMs?: number;
    } = {},
  ): Promise<boolean> {
    this.expire();
    if (signal.aborted) return false;
    // A helper's request: its title is a model's words (plain text, capped, in quotes on the card), it is never
    // offered Always or "for this job", and it waits in a quota of its own so it cannot crowd out his chats' asks
    const origin = options.origin ? { ...options.origin, title: words(options.origin.title, HELPER_TITLE_MAX) } : null;
    if (origin) options = { ...options, origin, always: undefined, job: undefined };
    const parked = [...this.waiting.values()].filter(item => item.parked);
    if (origin) {
      if (parked.filter(item => item.conversation === conversation).length >= PARKED_MAX)
        throw new AskFailed('Too many helper requests are waiting for him in this chat already.');
    } else if (this.waiting.size - parked.length >= WAITING_MAX)
      throw new AskFailed('Too many asks are waiting for him already.');
    let code = this.code();
    while (this.waiting.has(code)) code = this.code();
    const until = Math.min(
      this.now() + (origin ? Math.min(options.waitMs ?? APPROVAL_MS, PARKED_MS) : APPROVAL_MS),
      deadline,
    );
    const minutes = Math.max(1, Math.floor((until - this.now()) / 60_000));
    if (until - this.now() < 60_000) throw new AskFailed('Too little time is left in this turn to ask him.');
    const id = this.id();
    const decided = new Promise<boolean>(resolve => {
      // The turn was stopped: the ask is taken back, not answered
      const stop = () => this.settle(code, false, { status: 'withdrawn' });
      this.waiting.set(code, {
        id,
        code,
        conversation,
        action,
        until,
        card: options.card ?? null,
        whole: !options.wordsCut,
        job: options.job ?? null,
        denied: options.denied ?? null,
        noted: options.noted ?? null,
        parked: Boolean(origin),
        alwaysScope: options.alwaysScope ?? null,
        always: options.always ?? null,
        resolve: approved => {
          signal.removeEventListener('abort', stop);
          clearTimeout(timer);
          resolve(approved);
        },
      });
      signal.addEventListener('abort', stop, { once: true });
      const timer = setTimeout(() => this.settle(code, false, { status: 'expired' }), until - this.now());
      timer.unref?.();
    });
    // The record is for the card only: failing to keep it never stops the ask (the typed code still answers)
    this.recorded(() =>
      this.deps.record?.opened({
        id,
        conversation,
        action,
        code,
        canAlways: Boolean(options.always),
        canJob: Boolean(options.job),
        alwaysScope: options.alwaysScope ?? null,
        card: options.card ?? null,
        origin: options.origin ?? null,
        createdAt: this.now(),
        expiresAt: until,
      }),
    );
    try {
      await this.deps.tell(
        conversation,
        `${
          // Fixed words, with the helper's own title in quotes: it can never read as Ava or as anyone else
          options.origin
            ? `Request from helper “${options.origin.title}”. It asks before it does this:`
            : 'Ava asks before she does this:'
        }\n${action}\n\nReply YES ${code} to allow it, or NO ${code}. The code works once, for ${
          minutes >= 120 ? `${Math.floor(minutes / 60)} hours` : `${minutes} minute${minutes === 1 ? '' : 's'}`
        }.`,
      );
    } catch (error) {
      this.settle(code, false, { status: 'withdrawn' });
      throw new AskFailed(`The ask could not reach him: ${(error as Error).message}`.slice(0, 200));
    }
    return decided;
  }

  /**
   * His words in a conversation: when they answer a waiting ask of that conversation, it is settled and the reply to
   * send him comes back; otherwise null (the words are an ordinary message).
   */
  answer(conversation: string, text: string): string | null {
    const match = YES.exec(text) ?? NO.exec(text);
    if (!match) return null;
    this.expire();
    // Nothing waits in this conversation: "yes 1530" is an ordinary message, unless it is a code that just ran out
    const here = [...this.waiting.values()].filter(item => item.conversation === conversation);
    if (!here.length) {
      const late = this.expired.find(item => item.conversation === conversation && item.code === match[1]);
      return late ? 'That code has run out, so nothing was done. Ask again if you still want it.' : null;
    }
    const item = here.find(candidate => candidate.code === match[1]);
    if (!item) {
      // A typo cannot say which ask it meant, so it counts for the conversation: three close everything waiting there
      const wrong = (this.wrong.get(conversation) ?? 0) + 1;
      this.wrong.set(conversation, wrong);
      if (wrong < WRONG_CODES_MAX) return 'That is not the code I sent. Check the last ask.';
      for (const open of here)
        this.settle(open.code, false, { status: 'denied', via: 'typed-code', choice: 'wrong-codes' });
      return 'That is not the code I sent, three times: nothing was done. Ask again if you want it.';
    }
    const approved = YES.test(text);
    this.settle(
      item.code,
      approved,
      approved
        ? { status: 'answered', via: 'typed-code', choice: 'once' }
        : { status: 'denied', via: 'typed-code', choice: 'deny' },
    );
    return approved ? 'Allowed. Doing it now.' : 'OK, not done.';
  }

  /** What waits for him in a window chat, for its cards. */
  pending(conversation: string): PendingAsk[] {
    this.expire();
    return [...this.waiting.values()]
      .filter(item => item.conversation === conversation)
      .map(item => ({
        code: item.code,
        action: item.action,
        until: item.until,
        canAlways: Boolean(item.always) && item.whole,
      }));
  }

  /**
   * His click on a window chat's card. Only an ask of that conversation is settled; "always" only where the ask offered
   * it. Returns false when nothing waits under that code there (it ran out, or was answered).
   */
  decide(conversation: string, code: string, decision: Decision, fromCard = false, note = ''): boolean {
    this.expire();
    const item = this.waiting.get(code);
    if (!item || item.conversation !== conversation) return false;
    // "Always" only for what he could read whole: the kept card shows it all, the ask's words may not
    if (decision === 'always' && (!item.always || !(fromCard || item.whole))) return false;
    // "For this job" is a button of the kept card only
    if (decision === 'job' && !(fromCard && item.job)) return false;
    if (decision === 'always') item.always!();
    if (decision === 'job') item.job!();
    const said = note.trim().slice(0, 200);
    if (said) (decision === 'deny' ? item.denied : item.noted)?.(said);
    this.settle(
      code,
      decision !== 'deny',
      decision === 'deny'
        ? { status: 'denied', via: 'window', choice: 'deny', ...(said ? { note: said } : {}) }
        : { status: 'answered', via: 'window', choice: decision, ...(said ? { note: said } : {}) },
    );
    return true;
  }

  /** His click on a kept request's card (docs/agent-ui/spec.md §3.1): the same rules as `decide`, by its id. */
  decideById(conversation: string, id: string, decision: Decision, note?: string): boolean {
    this.expire();
    const item = [...this.waiting.values()].find(candidate => candidate.id === id);
    return item ? this.decide(conversation, item.code, decision, true, note ?? '') : false;
  }

  private settle(code: string, approved: boolean, outcome: AskOutcome): void {
    const item = this.waiting.get(code);
    if (!item) return;
    this.waiting.delete(code);
    if (![...this.waiting.values()].some(other => other.conversation === item.conversation))
      this.wrong.delete(item.conversation);
    this.recorded(() => this.deps.record?.settled(item.id, outcome));
    // A code that ran out (not one he answered) is remembered for a while
    if (!approved && item.until <= this.now()) {
      this.expired = [...this.expired, { conversation: item.conversation, code, at: this.now() }].slice(-20);
    }
    item.resolve(approved);
  }

  /** Keeping the record must never break or hang an ask. */
  private recorded(write: () => void): void {
    try {
      write();
    } catch (error) {
      console.error('[approvals] could not keep the request record:', (error as Error).message);
    }
  }

  private expire(): void {
    for (const item of [...this.waiting.values()]) {
      if (item.until > this.now()) continue;
      this.settle(item.code, false, { status: 'expired' });
    }
    this.expired = this.expired.filter(item => this.now() - item.at < APPROVAL_MS);
  }
}

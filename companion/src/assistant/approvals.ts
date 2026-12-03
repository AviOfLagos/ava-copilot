import { randomInt } from 'node:crypto';

/**
 * Approvals for Ava Brain's own tools that send (docs/desktop-app.md §7.4, D7b). Every send asks, every time, in the
 * place the request came from: the window's chat or his WhatsApp. The ask names the action and carries a 4-digit code
 * that expires; only his reply "YES <code>" in that same conversation approves, and only that request. A bare "yes"
 * approves nothing, and nothing an outsider sends can reach here (WhatsApp hands over his own chat's words only).
 * Widening access (a new person, a rule, a key) is never approved here: that is his click in the window.
 */

export const APPROVAL_MS = 10 * 60_000;
const WAITING_MAX = 10;
// Wrong codes in the conversation before its ask is dropped: four digits are not guessed
export const WRONG_CODES_MAX = 3;

interface Waiting {
  code: string;
  conversation: string;
  action: string;
  until: number;
  wrong: number;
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

export type Decision = 'once' | 'always' | 'deny';

/** Why an ask could not be put to him (the hourly limit, WhatsApp not linked): not his "no". */
export class AskFailed extends Error {}

export interface ApprovalsDeps {
  // Puts the ask in front of him, where the conversation is
  tell: (conversation: string, text: string) => Promise<void>;
  now?: () => number;
  code?: () => string;
}

// "YES 4821", "yes 4821.", "Yes, 4821" — the code is what counts
const YES = /^\s*yes[\s,.:!-]*(\d{4})\s*[.!]?\s*$/i;
const NO = /^\s*no[\s,.:!-]*(\d{4})\s*[.!]?\s*$/i;

export class Approvals {
  private readonly waiting = new Map<string, Waiting>();
  // Codes that ran out lately, by conversation, so "YES 4821" late is told so rather than taken as a new message
  private expired: { conversation: string; code: string; at: number }[] = [];
  private readonly now: () => number;
  private readonly code: () => string;

  constructor(private readonly deps: ApprovalsDeps) {
    this.now = deps.now ?? Date.now;
    this.code = deps.code ?? (() => String(randomInt(0, 10_000)).padStart(4, '0'));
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
    options: { always?: () => void } = {},
  ): Promise<boolean> {
    this.expire();
    if (signal.aborted) return false;
    if (this.waiting.size >= WAITING_MAX) throw new AskFailed('Too many asks are waiting for him already.');
    let code = this.code();
    while (this.waiting.has(code)) code = this.code();
    const until = Math.min(this.now() + APPROVAL_MS, deadline);
    const minutes = Math.max(1, Math.floor((until - this.now()) / 60_000));
    if (until - this.now() < 60_000) throw new AskFailed('Too little time is left in this turn to ask him.');
    const decided = new Promise<boolean>(resolve => {
      const stop = () => this.settle(code, false);
      this.waiting.set(code, {
        code,
        conversation,
        action,
        until,
        wrong: 0,
        always: options.always ?? null,
        resolve: approved => {
          signal.removeEventListener('abort', stop);
          clearTimeout(timer);
          resolve(approved);
        },
      });
      signal.addEventListener('abort', stop, { once: true });
      const timer = setTimeout(() => this.settle(code, false), until - this.now());
      timer.unref?.();
    });
    try {
      await this.deps.tell(
        conversation,
        `Ava asks before she does this:\n${action}\n\nReply YES ${code} to allow it, or NO ${code}. The code works once, for ${minutes} minute${minutes === 1 ? '' : 's'}.`,
      );
    } catch (error) {
      this.settle(code, false);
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
      for (const open of here) open.wrong += 1;
      for (const open of here.filter(candidate => candidate.wrong >= WRONG_CODES_MAX)) this.settle(open.code, false);
      return here.some(open => this.waiting.has(open.code))
        ? 'That is not the code I sent. Check the last ask.'
        : 'That is not the code I sent, three times: nothing was done. Ask again if you want it.';
    }
    const approved = YES.test(text);
    this.settle(item.code, approved);
    return approved ? 'Allowed. Doing it now.' : 'OK, not done.';
  }

  /** What waits for him in a window chat, for its cards. */
  pending(conversation: string): PendingAsk[] {
    this.expire();
    return [...this.waiting.values()]
      .filter(item => item.conversation === conversation)
      .map(item => ({ code: item.code, action: item.action, until: item.until, canAlways: Boolean(item.always) }));
  }

  /**
   * His click on a window chat's card. Only an ask of that conversation is settled; "always" only where the ask offered
   * it. Returns false when nothing waits under that code there (it ran out, or was answered).
   */
  decide(conversation: string, code: string, decision: Decision): boolean {
    this.expire();
    const item = this.waiting.get(code);
    if (!item || item.conversation !== conversation) return false;
    if (decision === 'always' && !item.always) return false;
    if (decision === 'always') item.always!();
    this.settle(code, decision !== 'deny');
    return true;
  }

  private settle(code: string, approved: boolean): void {
    const item = this.waiting.get(code);
    if (!item) return;
    this.waiting.delete(code);
    // A code that ran out (not one he answered) is remembered for a while
    if (!approved && item.until <= this.now()) {
      this.expired = [...this.expired, { conversation: item.conversation, code, at: this.now() }].slice(-20);
    }
    item.resolve(approved);
  }

  private expire(): void {
    for (const item of [...this.waiting.values()]) {
      if (item.until > this.now()) continue;
      this.settle(item.code, false);
    }
    this.expired = this.expired.filter(item => this.now() - item.at < APPROVAL_MS);
  }
}

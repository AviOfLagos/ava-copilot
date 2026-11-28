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

interface Waiting {
  code: string;
  conversation: string;
  until: number;
  resolve: (approved: boolean) => void;
}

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
  private readonly now: () => number;
  private readonly code: () => string;

  constructor(private readonly deps: ApprovalsDeps) {
    this.now = deps.now ?? Date.now;
    this.code = deps.code ?? (() => String(randomInt(0, 10_000)).padStart(4, '0'));
  }

  /** Asks him; true only on his "YES <code>" in this conversation before it expires or the turn stops. */
  async ask(conversation: string, action: string, signal: AbortSignal): Promise<boolean> {
    this.expire();
    if (this.waiting.size >= WAITING_MAX || signal.aborted) return false;
    let code = this.code();
    while (this.waiting.has(code)) code = this.code();
    const until = this.now() + APPROVAL_MS;
    const decided = new Promise<boolean>(resolve => {
      const stop = () => this.settle(code, false);
      this.waiting.set(code, {
        code,
        conversation,
        until,
        resolve: approved => {
          signal.removeEventListener('abort', stop);
          clearTimeout(timer);
          resolve(approved);
        },
      });
      signal.addEventListener('abort', stop, { once: true });
      const timer = setTimeout(() => this.settle(code, false), APPROVAL_MS);
      timer.unref?.();
    });
    try {
      await this.deps.tell(
        conversation,
        `Ava asks before she does this:\n${action}\n\nReply YES ${code} to allow it, or NO ${code}. The code works once, for 10 minutes.`,
      );
    } catch {
      this.settle(code, false);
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
    const item = this.waiting.get(match[1]);
    // A code from another conversation, or none waiting: not an answer, and it says so rather than guessing
    if (!item || item.conversation !== conversation) return 'That code is not waiting here (it may have expired).';
    const approved = YES.test(text);
    this.settle(item.code, approved);
    return approved ? 'Allowed. Doing it now.' : 'OK, not done.';
  }

  private settle(code: string, approved: boolean): void {
    const item = this.waiting.get(code);
    if (!item) return;
    this.waiting.delete(code);
    item.resolve(approved);
  }

  private expire(): void {
    for (const item of [...this.waiting.values()]) if (item.until <= this.now()) this.settle(item.code, false);
  }
}

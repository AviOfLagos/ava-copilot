import { randomBytes } from 'node:crypto';
import type { AskCardView, BrowserRequest } from '@protocol';
import { visible, words } from '../permissions/card';
import type { InteractionsStore } from './store';

/**
 * A browser step that waits for him (docs/agent-ui/spec.md §3.5), shown as a card in the task's chat. The extension
 * owns the request: its gate made it, its staleness check runs when it is answered, and the first answer wins there.
 * Ava Brain only mirrors it. His click in the window is passed to the extension, and the card closes when the
 * extension says what became of it. No typed code and no tool reaches this; "Always" is never offered here.
 *
 * Everything in a request came from a page or from the agent that read it: shown as plain text, in fixed frames.
 */

const WINDOW_CHAT = /^dc_[a-z0-9]{8,40}$/;
// The task ends long before this; a card never counts down on its own clock
const OPEN_MS = 24 * 60 * 60_000;
export const BROWSER_ID = 'int_br';

const HANDOVER: Record<string, { ask: string; effect: string }> = {
  login: {
    ask: 'Sign in yourself in Brave?',
    effect: 'Ava waits. She does not see or type your password. Press “I’ve done it” when you are signed in.',
  },
  captcha: {
    ask: 'Solve the “are you human” check in Brave?',
    effect: 'Ava waits. Press “I’ve done it” when the page lets you through.',
  },
  code: {
    ask: 'Type the one-time code yourself in Brave?',
    effect: 'Ava waits. She does not read your code. Press “I’ve done it” when it is in.',
  },
};

// The extension's gate kinds (src/storage/lib/settings/gateSettings.ts `COMMIT_KINDS`), and a connector's tool
const KIND: Record<string, string> = {
  send: 'send this',
  publish: 'publish this',
  submit: 'submit this form',
  delete: 'delete this',
  purchase: 'buy this',
  permission: 'change who has access',
  tool: 'use a connected tool',
};
// Cannot be undone: said on the card, and Allow once must be held
const FINAL = new Set(['delete', 'purchase']);

/** The card's words, made here from the extension's request. */
export function browserCard(request: BrowserRequest): AskCardView {
  const where = request.site ? `${visible(request.site)} · Brave on your Mac` : 'Brave on your Mac';
  if (request.mode === 'needs_user') {
    const lines = HANDOVER[request.kind] ?? {
      ask: 'A step in Brave needs you',
      effect: 'Ava waits for you in her panel in Brave.',
    };
    return {
      ...lines,
      final: false,
      where,
      payload: '',
      payloadCut: false,
      why: 'Only you can do this step.',
    };
  }
  const target = words(request.target || request.intent, 80);
  const fields = request.fields
    .slice(0, 6)
    .map(field => ({ label: words(field.label, 40) || 'Field', value: words(field.value, 200) }));
  return {
    ask: `Allow Ava to ${KIND[request.kind] ?? 'do this step'} in your browser?`,
    effect: target ? `She presses “${target}” on the page.` : 'She does this step on the page.',
    final: FINAL.has(request.kind),
    ...(FINAL.has(request.kind) ? { hold: true } : {}),
    where,
    payload: visible(request.context).slice(0, 500),
    payloadCut: request.context.length > 500,
    why: request.repeat
      ? 'This step may have been done already. Only your click runs it again.'
      : 'A step in your browser that sends, posts, deletes, buys or changes something always asks you.',
    ...(fields.length ? { facts: fields } : {}),
  };
}

interface Open {
  interactionId: string;
  taskId: string;
  requestId: string;
  chatId: string;
  answerable: boolean;
  // The click this Ava Brain passed on (none yet: undefined)
  sent?: boolean;
}

export interface BrowserRequestsDeps {
  interactions: Pick<InteractionsStore, 'openedBrowser' | 'settled' | 'withdrawBrowser'>;
  // Whether the paired extension takes answers from Ava Brain (an older one does not)
  canAnswer: () => boolean;
  // His click, on its way to the extension
  send: (taskId: string, requestId: string, approved: boolean) => void;
  now?: () => number;
  id?: () => string;
}

export class BrowserRequests {
  private readonly open = new Map<string, Open>();
  private readonly now: () => number;
  private readonly id: () => string;

  constructor(private readonly deps: BrowserRequestsDeps) {
    this.now = deps.now ?? Date.now;
    this.id = deps.id ?? (() => `${BROWSER_ID}${randomBytes(8).toString('hex')}`);
    // After a restart nothing here knows which task a card was for (its turn is gone too): the cards close, and the
    // step can still be answered in the panel in Brave
    deps.interactions.withdrawBrowser();
  }

  /** The extension says a task waits on this request. True when a card now shows it (a window chat only). */
  opened(task: { id: string; conversation: string }, request: BrowserRequest): boolean {
    if (!WINDOW_CHAT.test(task.conversation)) return false;
    const known = [...this.open.values()].find(item => item.taskId === task.id);
    if (known?.requestId === request.id) return true;
    // A task waits on one thing at a time: an earlier card of its is over
    if (known) this.close(known.interactionId, 'withdrawn', null);
    const interactionId = this.id();
    const answerable = request.answerable && this.deps.canAnswer();
    this.deps.interactions.openedBrowser({
      id: interactionId,
      chatId: task.conversation,
      handover: request.mode === 'needs_user',
      canAnswer: answerable,
      action: `${request.kind}: ${words(request.target || request.intent, 80)}`,
      card: browserCard(request),
      createdAt: this.now(),
      expiresAt: this.now() + OPEN_MS,
    });
    this.open.set(interactionId, {
      interactionId,
      taskId: task.id,
      requestId: request.id,
      chatId: task.conversation,
      answerable,
    });
    return true;
  }

  owns(interactionId: string): boolean {
    return interactionId.startsWith(BROWSER_ID);
  }

  /**
   * His click in the window. It is only sent on: the card stays open until the extension says what became of it.
   * False when the card had closed, is another chat's, or cannot be answered from here.
   */
  answer(chatId: string, interactionId: string, approved: boolean): boolean {
    const item = this.open.get(interactionId);
    if (!item || item.chatId !== chatId || !item.answerable) return false;
    // The first click is the one passed on: a second cannot turn a no into a yes on its way
    if (item.sent !== undefined && item.sent !== approved) return false;
    // The same click again (the first may not have reached Brave) goes again
    item.sent = approved;
    this.deps.send(item.taskId, item.requestId, approved);
    return true;
  }

  /** The extension says what became of a request: answered from the window, in its own panel, or gone. */
  settled(taskId: string, requestId: string, outcome: 'approved' | 'declined' | 'gone' | 'elsewhere'): void {
    const item = [...this.open.values()].find(open => open.taskId === taskId && open.requestId === requestId);
    if (!item) return;
    // "He allowed it in the window" is only believed for a click this Ava Brain passed on
    if (outcome === 'approved' && item.sent === true) this.close(item.interactionId, 'answered', 'window', 'once');
    else if (outcome === 'declined' && item.sent === false) this.close(item.interactionId, 'denied', 'window', 'deny');
    else if (outcome === 'elsewhere') this.close(item.interactionId, 'answered', 'panel', 'panel');
    else this.close(item.interactionId, 'withdrawn', null);
  }

  /** The task ended (answer, Stop, timeout): its card closes. */
  taskEnded(taskId: string): void {
    for (const item of [...this.open.values()])
      if (item.taskId === taskId) this.close(item.interactionId, 'withdrawn', null);
  }

  private close(
    interactionId: string,
    status: 'answered' | 'denied' | 'withdrawn',
    via: 'window' | 'panel' | null,
    choice: string | null = null,
  ): void {
    this.open.delete(interactionId);
    this.deps.interactions.settled(interactionId, status, via, choice);
  }
}

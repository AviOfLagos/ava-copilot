// Waiting until an element can take a click, as Playwright and Claude's own browser tools do (#267).
//
// A click dispatched at an element's centre lands on whatever is on top there. When a loading veil, a toast or a
// half-finished animation covers the element, today's click "succeeds" on the veil and nothing happens: the worst
// kind of failure, because nobody is told. Before a pointer action, the element is checked the way upstream's
// browser-control layer checks it (`browser-control/core/interaction/actionability.ts`): attached, visible, enabled,
// not moving and the top element at its centre. Each check is retried on a short schedule within a budget; what
// still fails is reported with its reason, so the agent can act on it instead of guessing.
import type { ElementHandle } from 'puppeteer-core/internal/api/ElementHandle.js';
import { wrapUntrustedContent } from '@src/background/agent/messages/utils';

/** The budget and schedule upstream uses: re-check at 0, 20, 100, 100, 500 ms, then every 500 ms, up to 5 s. */
export const ACTIONABLE_BUDGET_MS = 5_000;
const SCHEDULE = [0, 20, 100, 100, 500];

export type NotActionable = 'detached' | 'hidden' | 'disabled' | 'moving' | 'covered';

export interface Reading {
  ok: boolean;
  reason?: NotActionable;
  /** The element on top, for 'covered': its tag and a little text. */
  coveredBy?: string;
  rect?: { x: number; y: number; width: number; height: number };
}

/**
 * One reading, in the page. Self-contained: it runs from its source text, so it uses nothing from outside itself.
 * Scrolls the element to the middle of the view first when it is outside it.
 */
export function readActionable(el: Element): Reading {
  if (!el.isConnected) return { ok: false, reason: 'detached' };
  const style = window.getComputedStyle(el);
  let rect = el.getBoundingClientRect();
  if (style.visibility === 'hidden' || style.display === 'none' || rect.width === 0 || rect.height === 0) {
    return { ok: false, reason: 'hidden' };
  }
  const disabled =
    (el as HTMLButtonElement).disabled === true ||
    el.getAttribute('aria-disabled') === 'true' ||
    el.closest('fieldset[disabled]') !== null;
  if (disabled) return { ok: false, reason: 'disabled' };

  const inView =
    rect.top >= 0 && rect.left >= 0 && rect.bottom <= window.innerHeight && rect.right <= window.innerWidth;
  if (!inView) {
    el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' as ScrollBehavior });
    rect = el.getBoundingClientRect();
  }
  const x = Math.min(Math.max(rect.left + rect.width / 2, 0), window.innerWidth - 1);
  const y = Math.min(Math.max(rect.top + rect.height / 2, 0), window.innerHeight - 1);
  // The top element at the centre, followed into open shadow roots
  let top: Element | null = document.elementFromPoint(x, y);
  while (top && top.shadowRoot) {
    const inner: Element | null = top.shadowRoot.elementFromPoint(x, y);
    if (!inner || inner === top) break;
    top = inner;
  }
  const box = { x: rect.left, y: rect.top, width: rect.width, height: rect.height };
  // The element itself, something inside it (an icon in a button) or a label for it counts as hitting it
  const hits =
    top !== null &&
    (top === el ||
      el.contains(top) ||
      (top.getRootNode() as ShadowRoot).host === el ||
      (el instanceof HTMLInputElement && Array.from(el.labels ?? []).some(label => label.contains(top))));
  if (!hits) {
    const text = (top?.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, 40);
    const name = top ? top.tagName.toLowerCase() : 'nothing';
    return { ok: false, reason: 'covered', coveredBy: text ? `<${name}> "${text}"` : `<${name}>`, rect: box };
  }
  return { ok: true, rect: box };
}

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
const same = (a?: Reading['rect'], b?: Reading['rect']) =>
  !!a &&
  !!b &&
  Math.abs(a.x - b.x) < 2 &&
  Math.abs(a.y - b.y) < 2 &&
  Math.abs(a.width - b.width) < 2 &&
  Math.abs(a.height - b.height) < 2;

/** Thrown when a JavaScript dialog opened while waiting: the page is frozen, and the wait ends there. */
export class DialogOpenedError extends Error {
  constructor() {
    super('A JavaScript dialog is open on the page: answer it with handle_dialog first.');
    this.name = 'DialogOpenedError';
  }
}

export class NotActionableError extends Error {
  constructor(
    readonly reason: NotActionable,
    readonly detail: string,
  ) {
    super(detail);
    this.name = 'NotActionableError';
  }
}

/** Plain words for a reason, for the agent and the user. */
export function describeNotActionable(reading: Reading, waitedMs: number): string {
  const seconds = (waitedMs / 1000).toFixed(1);
  switch (reading.reason) {
    case 'detached':
      return 'The element was removed from the page.';
    case 'hidden':
      return `The element stayed hidden for ${seconds} s.`;
    case 'disabled':
      return `The element stayed disabled for ${seconds} s: something on the page must be done first.`;
    case 'moving':
      return `The element kept moving for ${seconds} s.`;
    case 'covered':
      // What covers it is page text: marked as such for the model
      return `The element stayed covered by ${reading.coveredBy ? wrapUntrustedContent(reading.coveredBy) : 'another element'} for ${seconds} s. Deal with that first (close it, or wait).`;
    default:
      return 'The element could not be used.';
  }
}

/**
 * Waits until the element can take a pointer action, and resolves with where it is. Throws a
 * NotActionableError with the last reason once the budget is spent; 'detached' ends the wait at once.
 */
export async function waitForActionable(
  handle: ElementHandle<Element>,
  budgetMs = ACTIONABLE_BUDGET_MS,
  // Resolves when a dialog opens: a frozen page never answers a reading, so the wait stops there
  dialogOpened?: Promise<unknown>,
): Promise<NonNullable<Reading['rect']>> {
  const stop = dialogOpened?.then((): never => {
    throw new DialogOpenedError();
  });
  stop?.catch(() => undefined);
  const start = Date.now();
  let attempt = 0;
  let previous: Reading['rect'];
  let last: Reading = { ok: false, reason: 'detached' };
  for (;;) {
    const reading = handle.evaluate(readActionable).catch((): Reading => ({ ok: false, reason: 'detached' }));
    last = await (stop ? Promise.race([reading, stop]) : reading);
    if (last.ok) {
      // Stable: two readings in the same place
      if (same(previous, last.rect)) return last.rect!;
      previous = last.rect;
      last = { ok: false, reason: 'moving', rect: last.rect };
    } else {
      previous = undefined;
    }
    if (last.reason === 'detached') break;
    const wait = attempt === 0 && last.reason === 'moving' ? 50 : SCHEDULE[Math.min(attempt + 1, SCHEDULE.length - 1)];
    if (Date.now() - start + wait > budgetMs) break;
    attempt++;
    await sleep(wait);
  }
  throw new NotActionableError(last.reason ?? 'detached', describeNotActionable(last, Date.now() - start));
}

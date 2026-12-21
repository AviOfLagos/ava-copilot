import type { OpenTarget } from '../../shared/targets';
import { openTarget } from './focus';

/**
 * The one way the window raises a Mac notification, always with the item it is about: its click brings Ava forward
 * and opens that item (views/focus.ts), never just a page. A test run raises none (no Notification under Vitest, and
 * none when a test drives the window), so tests never reach the Mac's Notification Center.
 *
 * A notice that needs him may carry `say`: one line that tells him who needs him and what to click. It is read aloud
 * only while he is not looking at Ava (the window is not in front), in the voice he chose, through the same floor as
 * every other spoken line (App listens for SAY_NOTICE_EVENT), so Quiet and Do not disturb hold it back too.
 */
export interface MacNotice {
  title: string;
  body: string;
  tag: string;
  target: OpenTarget;
  say?: string;
}

export const SAY_NOTICE_EVENT = 'ava-say-notice';
export interface SayNotice {
  id: string;
  words: string;
}

/** Whether something received as an event is a line to say (App checks before it speaks one). */
export function isSayNotice(value: unknown): value is SayNotice {
  if (!value || typeof value !== 'object') return false;
  const { id, words } = value as { id?: unknown; words?: unknown };
  return typeof id === 'string' && id.length > 0 && typeof words === 'string' && words.trim().length > 0;
}

/** Reads the notice's line aloud when he is away from the window. False when nothing was asked to be said. */
export function sayWhenAway(notice: Pick<MacNotice, 'tag' | 'say'>, focused: boolean): boolean {
  if (!notice.say?.trim() || focused) return false;
  window.dispatchEvent(new CustomEvent<SayNotice>(SAY_NOTICE_EVENT, { detail: { id: notice.tag, words: notice.say } }));
  return true;
}

export function notificationsHeld(): boolean {
  return import.meta.env.MODE === 'test' || Boolean(globalThis.navigator?.webdriver);
}

/** What a click on the notification does: the window comes forward and shows the item. */
export function clickNotice(target: OpenTarget): void {
  void window.ava.focusWindow?.().catch(() => undefined);
  window.focus();
  openTarget(target);
}

export function showMacNotice(notice: MacNotice): void {
  if (notificationsHeld()) return;
  // Said even when notifications are off for the app: then the voice is the only thing that reaches him
  sayWhenAway(notice, document.hasFocus());
  if (typeof Notification === 'undefined') return;
  try {
    const shown = new Notification(notice.title, { body: notice.body, tag: notice.tag, silent: false });
    shown.onclick = () => clickNotice(notice.target);
  } catch {
    // Notifications off for the app: the badge and the page still say it
  }
}

import type { OpenTarget } from '../../shared/targets';
import { openTarget } from './focus';

/**
 * The one way the window raises a Mac notification, always with the item it is about: its click brings Ava forward
 * and opens that item (views/focus.ts), never just a page. A test run raises none (no Notification under Vitest, and
 * none when a test drives the window), so tests never reach the Mac's Notification Center.
 */
export interface MacNotice {
  title: string;
  body: string;
  tag: string;
  target: OpenTarget;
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
  if (notificationsHeld() || typeof Notification === 'undefined') return;
  try {
    const shown = new Notification(notice.title, { body: notice.body, tag: notice.tag, silent: false });
    shown.onclick = () => clickNotice(notice.target);
  } catch {
    // Notifications off for the app: the badge and the page still say it
  }
}

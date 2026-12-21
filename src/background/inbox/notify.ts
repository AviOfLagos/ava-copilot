import type { InboxItem } from '@extension/storage';
import { NOTIFY_MIN_GAP_MS } from './constants';
import { showNotification } from '../notices/os';
import { inboxTarget } from '../notices/targets';
import { approvalAlert } from './who';

/** Whether a desktop notification may fire now, given when the last one went out. */
export function shouldNotify(lastAt: number, now: number, minGapMs: number = NOTIFY_MIN_GAP_MS): boolean {
  return now - lastAt >= minGapMs;
}

const SESSION_KEY = 'inbox-last-notified';

async function lastNotifiedAt(): Promise<number> {
  const stored = await chrome.storage.session.get(SESSION_KEY);
  return typeof stored[SESSION_KEY] === 'number' ? stored[SESSION_KEY] : 0;
}

/**
 * A desktop notification for a high-priority item, throttled so a burst never raises more than one
 * every couple of minutes. The body is the item's title only (never the untrusted message body).
 */
export async function notifyHighPriority(item: InboxItem, now: number = Date.now()): Promise<void> {
  if (item.priority !== 'high') return;
  if (!(await shouldNotify(await lastNotifiedAt(), now))) return;
  await chrome.storage.session.set({ [SESSION_KEY]: now });
  await showNotification(
    `inbox:${item.id}`,
    {
      type: 'basic',
      iconUrl: chrome.runtime.getURL('icon-128.png'),
      title: 'Ava Copilot',
      message: item.title.slice(0, 200),
      priority: 1,
    },
    // Its click opens the item, or the chat whose card waits on the user
    inboxTarget(item),
  ).catch(() => {});
}

/**
 * An approval is on screen every time, not only when it is marked high priority: the spoken line alone never said
 * where it waits. The alert says who needs him and what to do, stays until he answers it, and its click opens the
 * item (or the chat whose card waits). Never throttled: each one is a different thing he has to answer.
 */
export async function notifyApproval(item: InboxItem, agentName: string | null = null): Promise<void> {
  if (item.kind !== 'approval') return;
  const alert = approvalAlert(item, agentName);
  await showNotification(
    `inbox:${item.id}`,
    {
      type: 'basic',
      iconUrl: chrome.runtime.getURL('icon-128.png'),
      title: alert.title,
      message: alert.message,
      priority: 2,
      requireInteraction: true,
    },
    inboxTarget(item),
  ).catch(() => {});
}

/** Takes an item's alert off the screen once it no longer waits on him. */
export async function clearInboxAlert(itemId: string): Promise<void> {
  await chrome.notifications.clear(`inbox:${itemId}`);
}

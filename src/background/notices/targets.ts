import type { InboxItem } from '@extension/storage';

/**
 * Where a notification's click takes the user: the one thing that needs him, not just the panel. The panel shows it
 * (src/side-panel/notifications/useNotificationTarget.ts): the chat with its waiting card, the Inbox item with its
 * action focused, or a place. Pure, so it is tested without a browser.
 */
export type NotificationTarget =
  | { kind: 'thread'; threadId: string }
  | { kind: 'inbox'; itemId: string }
  | { kind: 'place'; place: string }
  // Only the panel: its home shows what the notification was about (What's new, the voice)
  | { kind: 'panel' };

// What a click asked the panel to show; the panel takes it (once) on opening, or at once when it is already open
export const OPEN_TARGET_KEY = 'open-target';
export type OpenTargetRequest = NotificationTarget & { at: number };

/**
 * An Inbox item's target. An item that stands for a chat waiting on the user (a sign-in, a code, a stuck task: an
 * "open_thread" approval) opens that chat, where its card and Continue are; anything else opens the item itself.
 */
export function inboxTarget(item: Pick<InboxItem, 'id' | 'approval'>): NotificationTarget {
  const requestId = item.approval?.requestId;
  if (item.approval?.action === 'open_thread' && requestId?.startsWith('thread:')) {
    const threadId = requestId.slice('thread:'.length);
    if (threadId) return { kind: 'thread', threadId };
  }
  return { kind: 'inbox', itemId: item.id };
}

export function isOpenTargetRequest(value: unknown): value is OpenTargetRequest {
  if (!value || typeof value !== 'object') return false;
  const target = value as Record<string, unknown>;
  if (typeof target.at !== 'number') return false;
  switch (target.kind) {
    case 'thread':
      return typeof target.threadId === 'string' && target.threadId.length > 0;
    case 'inbox':
      return typeof target.itemId === 'string' && target.itemId.length > 0;
    case 'place':
      return typeof target.place === 'string' && target.place.length > 0;
    case 'panel':
      return true;
    default:
      return false;
  }
}

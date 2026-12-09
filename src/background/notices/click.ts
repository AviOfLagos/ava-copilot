import { openPanelInWindow } from '../threads/tabPanels';
import { createLogger } from '../log';
import { targetOf } from './os';
import { OPEN_TARGET_KEY } from './targets';
import type { NotificationTarget, OpenTargetRequest } from './targets';

const logger = createLogger('NotificationClick');

/**
 * A click on a notification raised with a target: the panel opens in the window the user is in and shows that one
 * thing (the chat and its waiting card, the Inbox item and its action). The click is the user's gesture, which is
 * what lets the side panel open.
 */
export async function openNotificationTarget(target: NotificationTarget, now = Date.now()): Promise<void> {
  const request: OpenTargetRequest = { ...target, at: now };
  await chrome.storage.session.set({ [OPEN_TARGET_KEY]: request });
  const window = await chrome.windows.getLastFocused({ windowTypes: ['normal'] }).catch(() => undefined);
  if (window?.id === undefined) return;
  await openPanelInWindow(window.id).catch(error => logger.warning('Could not open the panel', error));
  await chrome.windows.update(window.id, { focused: true }).catch(() => undefined);
}

export async function onNotificationClicked(notificationId: string): Promise<void> {
  const target = await targetOf(notificationId);
  if (!target) return;
  await chrome.notifications.clear(notificationId).catch(() => undefined);
  await openNotificationTarget(target);
}

chrome.notifications?.onClicked.addListener(id => void onNotificationClicked(id).catch(() => undefined));

import type { NotificationTarget } from './targets';

/**
 * The one way the extension raises an OS notification. Every other file calls `showNotification`, never
 * `chrome.notifications.create` (src/background/notices/__tests__/os.test.ts checks the source for it).
 *
 * A test browser sets HELD_KEY in storage.local (e2e/harness.mjs does it as soon as the extension starts). There a
 * notification is only written to a list in session storage, which tests read, so a test run never reaches the
 * Notification Center of the Mac it runs on: the scripted "Sign in needed: Run the scripted scenario type-password"
 * once did, and looked like Ava needing the user.
 */
export const OS_NOTIFICATIONS_HELD_KEY = 'os-notifications-held';
export const HELD_NOTIFICATIONS_KEY = 'os-notifications-held-log';
const HELD_MAX = 100;
// Each notification's target (./targets.ts), by notification id, for its click (./click.ts)
export const NOTIFICATION_TARGETS_KEY = 'notification-targets';
const TARGETS_MAX = 100;

export interface HeldNotification {
  id: string;
  title: string;
  message: string;
  at: number;
  target: NotificationTarget | null;
}

async function held(): Promise<boolean> {
  try {
    return (await chrome.storage.local.get(OS_NOTIFICATIONS_HELD_KEY))[OS_NOTIFICATIONS_HELD_KEY] === true;
  } catch {
    return false;
  }
}

// One write at a time, so two notifications raised together both land in the list
let writing: Promise<unknown> = Promise.resolve();
function serial(write: () => Promise<void>): Promise<void> {
  const next = writing.then(write);
  writing = next.catch(() => undefined);
  return next;
}

function keepTarget(id: string, target: NotificationTarget): Promise<void> {
  return serial(async () => {
    const stored = await chrome.storage.session.get(NOTIFICATION_TARGETS_KEY);
    const targets = (stored[NOTIFICATION_TARGETS_KEY] ?? {}) as Record<string, NotificationTarget>;
    delete targets[id];
    const kept = Object.entries({ ...targets, [id]: target }).slice(-TARGETS_MAX);
    await chrome.storage.session.set({ [NOTIFICATION_TARGETS_KEY]: Object.fromEntries(kept) });
  });
}

/** The target a notification was raised with, or null (then its own feature's listener handles the click). */
export async function targetOf(id: string): Promise<NotificationTarget | null> {
  const stored = await chrome.storage.session
    .get(NOTIFICATION_TARGETS_KEY)
    .catch(() => ({}) as Record<string, unknown>);
  return ((stored[NOTIFICATION_TARGETS_KEY] ?? {}) as Record<string, NotificationTarget>)[id] ?? null;
}

function keep(entry: HeldNotification): Promise<void> {
  return serial(async () => {
    const stored = await chrome.storage.session.get(HELD_NOTIFICATIONS_KEY);
    const list = Array.isArray(stored[HELD_NOTIFICATIONS_KEY])
      ? (stored[HELD_NOTIFICATIONS_KEY] as HeldNotification[])
      : [];
    await chrome.storage.session.set({ [HELD_NOTIFICATIONS_KEY]: [...list, entry].slice(-HELD_MAX) });
  });
}

/**
 * Raises a notification, or in a test browser only records it. Resolves to the notification's id. `target` is what
 * its click opens (./click.ts); a notification without one is handled by its own feature's listener (buttons, the
 * brief, meetings).
 */
export async function showNotification(
  id: string,
  options: chrome.notifications.NotificationCreateOptions,
  target: NotificationTarget | null = null,
): Promise<string> {
  if (target) await keepTarget(id, target).catch(() => undefined);
  if (await held()) {
    await keep({ id, title: options.title, message: options.message, at: Date.now(), target });
    return id;
  }
  return chrome.notifications.create(id, options);
}

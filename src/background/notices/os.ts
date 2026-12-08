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

export interface HeldNotification {
  id: string;
  title: string;
  message: string;
  at: number;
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
function keep(entry: HeldNotification): Promise<void> {
  const next = writing.then(async () => {
    const stored = await chrome.storage.session.get(HELD_NOTIFICATIONS_KEY);
    const list = Array.isArray(stored[HELD_NOTIFICATIONS_KEY])
      ? (stored[HELD_NOTIFICATIONS_KEY] as HeldNotification[])
      : [];
    await chrome.storage.session.set({ [HELD_NOTIFICATIONS_KEY]: [...list, entry].slice(-HELD_MAX) });
  });
  writing = next.catch(() => undefined);
  return next;
}

/** Raises a notification, or in a test browser only records it. Resolves to the notification's id. */
export async function showNotification(
  id: string,
  options: chrome.notifications.NotificationCreateOptions,
): Promise<string> {
  if (await held()) {
    await keep({ id, title: options.title, message: options.message, at: Date.now() });
    return id;
  }
  return chrome.notifications.create(id, options);
}

/**
 * The Inbox item a notification's click asked the Inbox to show (useNotificationTarget sets it, InboxPlace takes
 * it). A module value with listeners, so the Inbox takes it whether it was already open or opens for it.
 */
// `id` null: no item, only `note` to say (the chat a notification named is gone)
type Asked = { id: string | null; note: string | null; seq: number };
let pendingItem: Asked | null = null;
let seq = 0;
const listeners = new Set<() => void>();

export function askInboxItem(id: string | null, note: string | null = null): void {
  pendingItem = { id, note, seq: ++seq };
  for (const listener of listeners) listener();
}

export function peekInboxItem(): Asked | null {
  return pendingItem;
}

export function takeInboxItem(request: { seq: number }): void {
  if (pendingItem?.seq === request.seq) pendingItem = null;
}

export function onInboxItemAsked(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/**
 * Brings the waiting action forward: scrolls it into view and focuses it, once it is drawn. A chat's card or an
 * Inbox item marks its action with `data-needs-you-action`; one that only answers an approval is marked
 * `data-needs-you-look` and a hold-to-confirm card has neither, so those are only scrolled to.
 */
export function focusWaitingAction(root: ParentNode = document, tries = 8, start = document.activeElement): void {
  // He moved on while it was drawn: leave his focus where he put it
  if (document.activeElement !== start) return;
  const action = root.querySelector<HTMLElement>('[data-needs-you-action]');
  // An approval's Approve is only brought into view, never focused: one stray Return would approve it unread
  const card =
    action ??
    root.querySelector<HTMLElement>('[data-needs-you-look]') ??
    root.querySelector<HTMLElement>('[role="alertdialog"]');
  if (!card) {
    if (tries > 0) window.setTimeout(() => focusWaitingAction(root, tries - 1, start), 150);
    return;
  }
  card.scrollIntoView({ block: 'center' });
  // A question card already put the cursor in its first answer: that is where he starts
  if (document.activeElement?.closest('[role="alertdialog"]')) return;
  action?.focus();
}

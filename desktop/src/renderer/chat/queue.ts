import type { ChatAttachment } from '@protocol';

/**
 * Messages he writes or says while Ava is still answering (#271). They wait in the window, shown above the box, where
 * he can edit or remove them; when her answer ends they go as one message, as Claude Code does. "Send now" stops her
 * and sends them at once. Stop alone puts them back in the box, so nothing he wrote goes without him seeing it.
 * Pure, so it is tested without a window.
 */

export interface Queued {
  id: string;
  text: string;
  attachments: ChatAttachment[];
  // Said rather than typed: her answer to it is read aloud when he chose that
  spoken: boolean;
}

// One chat's waiting messages; each chat keeps its own while he looks at another
export type Queues = Record<string, Queued[]>;

// The most messages that wait at once; past this a new one joins the last
export const QUEUE_MAX = 10;

export function enqueue(queue: Queued[], item: Queued): Queued[] {
  if (!item.text.trim() && !item.attachments.length) return queue;
  if (queue.length < QUEUE_MAX) return [...queue, item];
  const last = queue[queue.length - 1];
  return [...queue.slice(0, -1), joinTwo(last, item)];
}

export function removeQueued(queue: Queued[], id: string): Queued[] {
  return queue.filter(item => item.id !== id);
}

/** What goes when her answer ends: every waiting message as one, each on its own paragraph. */
export function merge(queue: Queued[]): Queued | null {
  if (!queue.length) return null;
  return queue.slice(1).reduce(joinTwo, queue[0]);
}

function joinTwo(a: Queued, b: Queued): Queued {
  const text = [a.text.trim(), b.text.trim()].filter(Boolean).join('\n\n');
  return { id: a.id, text, attachments: [...a.attachments, ...b.attachments], spoken: a.spoken && b.spoken };
}

/** The box after Stop: what he was typing, with the waiting messages put back in front of it. */
export function backToBox(queue: Queued[], draft: string): string {
  return [...queue.map(item => item.text.trim()), draft.trim()].filter(Boolean).join('\n\n');
}

/** A short line for a waiting message in the list above the box. */
export function queuedLabel(item: Queued): string {
  const words = item.text.trim().replace(/\s+/g, ' ');
  const files = item.attachments.length;
  const fileNote = files ? `${files} ${files === 1 ? 'file' : 'files'}` : '';
  if (!words) return fileNote;
  return fileNote ? `${words} (+ ${fileNote})` : words;
}

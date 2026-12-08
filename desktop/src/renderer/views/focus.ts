import { useEffect, useState } from 'react';
import { isTarget } from '../../shared/targets';
import type { OpenTarget } from '../../shared/targets';
import { OPEN_VIEW_EVENT } from './registry';

/**
 * The item a Mac notification or an ava:// link asked to show. App opens the view (OPEN_VIEW_EVENT); the view takes
 * the request here, finds the item and marks it, or says it is gone. Each request has its own number, so the same
 * item asked for twice is shown twice.
 */
export interface FocusRequest {
  view: OpenTarget['view'];
  id: string | null;
  seq: number;
  // 'click': his click on Ava's own notification, so the item's action may be focused and it may be marked read.
  // 'link': an ava:// link, which any page can open: the item is only shown, never changed or made one key away
  source: 'click' | 'link';
}

let pending: FocusRequest | null = null;
let seq = 0;
const listeners = new Set<() => void>();

/** Shows the target: opens its view and leaves the item for the view to take. */
export function openTarget(target: unknown, source: FocusRequest['source'] = 'click'): void {
  if (!isTarget(target)) return;
  pending = { view: target.view, id: target.id, seq: ++seq, source };
  window.dispatchEvent(new CustomEvent(OPEN_VIEW_EVENT, { detail: target.view }));
  for (const listener of listeners) listener();
}

/** The view's own request, until it calls `done`. */
export function useFocusRequest(view: OpenTarget['view']): { request: FocusRequest | null; done: () => void } {
  const [request, setRequest] = useState<FocusRequest | null>(() => (pending?.view === view ? pending : null));
  useEffect(() => {
    const update = () => setRequest(pending?.view === view ? pending : null);
    update();
    listeners.add(update);
    return () => {
      listeners.delete(update);
    };
  }, [view]);
  const done = () => {
    if (request && pending?.seq === request.seq) pending = null;
    setRequest(null);
  };
  return { request, done };
}

/** Tests only. */
export function pendingFocus(): FocusRequest | null {
  return pending;
}

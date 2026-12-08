import { useEffect, useRef } from 'react';
import { OPEN_TARGET_KEY, isOpenTargetRequest } from '@src/background/notices/targets';
import type { OpenTargetRequest } from '@src/background/notices/targets';
import { askInboxItem, focusWaitingAction } from './pending';

// A click older than this was not for this opening of the panel
const FRESH_MS = 60_000;

export interface TargetHandlers {
  // This panel's tab, or null for a window-wide panel
  panelTab: number | null;
  openThread: (threadId: string) => Promise<boolean>;
  go: (place: string) => void;
}

/**
 * A notification's click (src/background/notices/click.ts) leaves its target in session storage and opens the panel.
 * The panel in the active tab of the window the user is in takes it, once: on opening, or at once if it was open.
 */
export function useNotificationTarget(handlers: TargetHandlers, goneLine: string): void {
  const latest = useRef(handlers);
  latest.current = handlers;

  useEffect(() => {
    let cancelled = false;
    // The opening read and a change can both see the request: one takes it
    let taking = false;
    const take = async () => {
      if (taking) return;
      taking = true;
      try {
        await takeOnce();
      } finally {
        taking = false;
      }
    };
    const takeOnce = async () => {
      const stored = (await chrome.storage.session.get(OPEN_TARGET_KEY))[OPEN_TARGET_KEY];
      if (cancelled || !isOpenTargetRequest(stored) || Date.now() - stored.at > FRESH_MS) return;
      if (latest.current.panelTab !== null) {
        const [active] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
        if (active?.id !== latest.current.panelTab) return;
      }
      // Taken by this panel only: another tab's panel does not show it too
      await chrome.storage.session.remove(OPEN_TARGET_KEY);
      await show(stored);
    };
    const show = async (target: OpenTargetRequest) => {
      const { go, openThread } = latest.current;
      if (target.kind === 'thread') {
        if (await openThread(target.threadId)) focusWaitingAction();
        else {
          // The chat is gone: the Inbox says so, over what still waits
          go('inbox');
          askInboxItem(null, goneLine);
        }
      } else if (target.kind === 'inbox') {
        go('inbox');
        askInboxItem(target.itemId);
      } else if (target.kind === 'place') go(target.place);
    };
    void take();
    const onChange = (changes: Record<string, chrome.storage.StorageChange>, area: string) => {
      if (area === 'session' && changes[OPEN_TARGET_KEY]?.newValue) void take();
    };
    chrome.storage.onChanged.addListener(onChange);
    return () => {
      cancelled = true;
      chrome.storage.onChanged.removeListener(onChange);
    };
  }, [goneLine]);
}

/**
 * The window's way back: every page he moved from, newest last, as a browser keeps it. Pure, so it is tested without
 * a window. Back returns to the page before, wherever he came from (the sidebar, Help, a button in the chat).
 */

// The most pages kept
export const HISTORY_MAX = 30;

/** He moved from one page to another: the one he left is where Back goes. Staying on a page changes nothing. */
export function moved(history: readonly string[], from: string, to: string): string[] {
  if (from === to) return [...history];
  return [...history, from].slice(-HISTORY_MAX);
}

/** Back: the page to show, and what is left behind it; null when there is nowhere to go back to. */
export function back(history: readonly string[]): { to: string; history: string[] } | null {
  if (!history.length) return null;
  return { to: history[history.length - 1], history: history.slice(0, -1) };
}

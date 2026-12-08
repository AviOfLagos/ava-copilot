import { nearestTextScale, stepTextScale } from '@appearance';

/**
 * A text size change from the menu bar (docs/appearance.md). Hand QA 2026-12-08: ⌘= set Chromium's own page zoom,
 * which nothing in Ava shows, on top of Settings › Text size. At 980 points wide the window then read as narrow: the
 * menu became a drawer and "Hide chats" did nothing. Now ⌘=, ⌘− and ⌘0 move Text size, and a zoom left from before
 * is folded into it once, so the page itself always stays at 100%.
 */
export type TextSizeChange = { step: 1 | -1 } | { reset: true } | { fold: number } | { pending: true };
// { pending: true } only says "a fold waits": the window takes it with takeZoomFold, so it is applied once, whether
// the page loaded before or after the window started listening

/** Chromium's zoom factor for a zoom level: each level is 20% more. */
export const zoomFactor = (level: number) => 1.2 ** level;

export function nextTextScale(current: number, change: TextSizeChange): number {
  if ('step' in change) return stepTextScale(current, change.step);
  if ('reset' in change) return 100;
  if ('pending' in change) return current;
  // The same size on screen as before, as near as the steps allow
  return Number.isFinite(change.fold) && change.fold > 0 ? nearestTextScale(current * change.fold) : current;
}

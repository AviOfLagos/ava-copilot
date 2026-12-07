// The element an action names, found again when the page drew it anew (#267). See relocate.ts.
//
// The node passed in is the one the model was shown. The page is read now, and the element taken from that
// reading: the node at the same path when it is still the same control, or else the one control that looks the
// same. Never "whatever is at that index now": after a redraw that may be a different button.
import type Page from '@src/background/browser/page';
import type { DOMElementNode } from '@src/background/browser/dom/views';
import { findSameElement, fingerprint, rowContext } from './relocate';

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

/** Re-reads of the page while it may still be drawing: after 0.3, 0.7 and 1 s more. */
const REREAD_MS = [300, 700, 1000];

export interface Resolved {
  node: DOMElementNode;
  /** The page drew the element anew and it was found again by its name. */
  refound: boolean;
}

/**
 * In one reading of the page: the element itself, or the one that is the same control (see findSameElement).
 * `seen` is the state the model was shown, which says whether it had look-alikes to choose between.
 */
export function sameIn(
  node: DOMElementNode,
  map: Map<number, DOMElementNode>,
  seen?: Map<number, DOMElementNode> | null,
): Resolved | null {
  const wanted = fingerprint(node);
  const row = rowContext(node);
  for (const candidate of map.values()) {
    if (candidate === node) return { node, refound: false };
    // Unchanged: the same control at the same path, in the same row
    if (candidate.xpath === node.xpath && fingerprint(candidate) === wanted && rowContext(candidate) === row) {
      return { node: candidate, refound: false };
    }
  }
  const same = findSameElement(node, map, seen);
  return same ? { node: same, refound: same.xpath !== node.xpath } : null;
}

/**
 * The element to act on, from a reading of the page taken now. Null when it is gone, or when the page now has
 * several that look the same and nothing tells them apart.
 */
export async function resolveElement(
  page: Page,
  node: DOMElementNode,
  seen?: Map<number, DOMElementNode> | null,
): Promise<Resolved | null> {
  const cached = page.getCachedState();
  const first = cached ? sameIn(node, cached.selectorMap, seen) : null;
  if (first) return first;
  for (const wait of [0, ...REREAD_MS]) {
    if (wait) await sleep(wait);
    const state = await page.getState().catch(() => null);
    if (!state) continue;
    const found = sameIn(node, state.selectorMap, seen);
    if (found) return found;
  }
  return null;
}

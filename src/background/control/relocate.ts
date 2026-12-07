// Finding an element again after the page drew it anew (#267).
//
// The agent picks an element by its index in the page state it read. Between that read and the action, a page can
// rebuild the part it sits in: the element is still there, with the same name, but it is a new node with a new
// path, and the stored selector no longer finds it. Today's click then fails as "element no longer available" and
// the whole step is spent. Here the page is read again and the same element looked up by what a person would
// recognise it by: its tag, its accessible name and the attributes that identify a control.
import type { DOMElementNode } from '@src/background/browser/dom/views';

// Attributes that name a control, in order of how much they say. An id is left out: pages that redraw often make
// ids up (`report-1`, `report-2`), and two names that agree are better evidence than one id that does not.
const IDENTIFYING = ['aria-label', 'name', 'placeholder', 'title', 'alt', 'href', 'type', 'role', 'value'] as const;

/** What identifies an element for a person: tag, identifying attributes and its own text. */
export function fingerprint(node: DOMElementNode): string {
  const parts = [String(node.tagName ?? '').toLowerCase()];
  for (const key of IDENTIFYING) {
    const value = node.attributes[key];
    if (value) parts.push(`${key}=${value.trim()}`);
  }
  parts.push(`text=${node.getAllTextTillNextClickableElement(2).replace(/\s+/g, ' ').trim()}`);
  return parts.join('|');
}

/**
 * The element in a fresh page state that is the same as `old`: the one element with the same fingerprint. When
 * several match (a list of "Open" buttons), the one nearest to where the old one was, if the page says where; if
 * it cannot tell them apart it returns null rather than guess, because clicking the wrong "Delete" is worse than
 * failing.
 */
export function findSameElement(old: DOMElementNode, fresh: Map<number, DOMElementNode>): DOMElementNode | null {
  const wanted = fingerprint(old);
  const matches = [...fresh.values()].filter(node => fingerprint(node) === wanted);
  if (matches.length === 1) return matches[0];
  if (matches.length === 0) return null;

  const at = old.pageCoordinates?.center;
  if (!at) return null;
  const ranked = matches
    .map(node => {
      const center = node.pageCoordinates?.center;
      return { node, distance: center ? Math.hypot(center.x - at.x, center.y - at.y) : Infinity };
    })
    .sort((a, b) => a.distance - b.distance);
  // Only a clear winner: the nearest must be much nearer than the next
  if (ranked[0].distance === Infinity) return null;
  if (ranked[1].distance !== Infinity && ranked[1].distance < ranked[0].distance * 3 + 20) return null;
  return ranked[0].node;
}

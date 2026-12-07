// Finding an element again after the page drew it anew (#267).
//
// The agent picks an element by its index in the page state it read. Between that read and the action, a page can
// rebuild the part it sits in: the element is still there, with the same name, but it is a new node with a new
// path, and the stored selector no longer finds it. Today's click then fails as "element no longer available" and
// the whole step is spent. Here the page is read again and the same element looked up by what a person would
// recognise it by: its tag, its accessible name and the attributes that identify a control.
import { DOMElementNode } from '@src/background/browser/dom/views';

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

/** All the text under a node, joined. */
function textUnder(node: DOMElementNode): string {
  const parts: string[] = [];
  const walk = (current: DOMElementNode) => {
    for (const child of current.children) {
      if (child instanceof DOMElementNode) walk(child);
      else if ('text' in child && typeof child.text === 'string') parts.push(child.text);
    }
  };
  walk(node);
  return parts.join(' ').replace(/\s+/g, ' ').trim();
}

/**
 * What tells one of several look-alikes apart: the text of the nearest ancestor that shows more than the
 * element itself, such as the row a "Delete" button sits in ("Invoice 12 · Delete").
 */
export function rowContext(node: DOMElementNode): string {
  const own = textUnder(node);
  for (let parent = node.parent; parent; parent = parent.parent) {
    const text = textUnder(parent);
    if (text !== own) return text.slice(0, 200);
  }
  return '';
}

const lookAlikes = (node: DOMElementNode, map: Map<number, DOMElementNode>) => {
  const wanted = fingerprint(node);
  return [...map.values()].filter(candidate => fingerprint(candidate) === wanted);
};

/**
 * The element in a fresh page state that is the same as `old`. When the page shows exactly one element that looks
 * like it, and the model was shown only one, that one. When there are several ("Delete" in every row), the one in
 * the same row, by the row's text; if that does not settle it, null rather than a guess, because clicking the
 * wrong "Delete" is worse than failing.
 */
export function findSameElement(
  old: DOMElementNode,
  fresh: Map<number, DOMElementNode>,
  seen?: Map<number, DOMElementNode> | null,
): DOMElementNode | null {
  const candidates = lookAlikes(old, fresh);
  if (candidates.length === 0) return null;
  const severalBefore = seen ? lookAlikes(old, seen).length > 1 : false;
  if (candidates.length === 1 && !severalBefore) return candidates[0];
  const row = rowContext(old);
  if (!row) return null;
  const sameRow = candidates.filter(candidate => rowContext(candidate) === row);
  return sameRow.length === 1 ? sameRow[0] : null;
}

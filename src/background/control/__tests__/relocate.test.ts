import { describe, expect, it } from 'vitest';
import { DOMElementNode, DOMTextNode } from '@src/background/browser/dom/views';
import { findSameElement, fingerprint } from '../relocate';
import { sameIn } from '../resolve';

function button(
  text: string,
  xpath: string,
  attributes: Record<string, string> = {},
  center?: { x: number; y: number },
) {
  const node = new DOMElementNode({
    tagName: 'button',
    xpath,
    attributes,
    children: [],
    isVisible: true,
    isInteractive: true,
    highlightIndex: 0,
  });
  node.children.push(new DOMTextNode(text, true, node));
  if (center) {
    const corner = { x: 0, y: 0 };
    node.pageCoordinates = {
      topLeft: corner,
      topRight: corner,
      bottomLeft: corner,
      bottomRight: corner,
      center,
      width: 10,
      height: 10,
    };
  }
  return node;
}

const mapOf = (...nodes: DOMElementNode[]) => new Map(nodes.map((node, i) => [i, node]));

describe('finding an element again after a redraw', () => {
  it('ignores the made-up id and the new path, and keys on the name', () => {
    const before = button('Open report', 'html/body/div/button', { id: 'report-1' });
    const after = button('Open report', 'html/body/section/ul/li/span/button', { id: 'report-2' });
    expect(fingerprint(before)).toBe(fingerprint(after));
    expect(findSameElement(before, mapOf(button('Dismiss update', 'x'), after))).toBe(after);
  });

  it('does not take a control with another name', () => {
    const before = button('Open report', 'a', { 'aria-label': 'Open report' });
    expect(findSameElement(before, mapOf(button('Open report', 'b', { 'aria-label': 'Close report' })))).toBeNull();
  });

  it('tells look-alikes apart by their row, and will not guess when it cannot', () => {
    const row = (name: string, xpath: string) => {
      const li = new DOMElementNode({
        tagName: 'li',
        xpath: `${xpath}/..`,
        attributes: {},
        children: [],
        isVisible: true,
      });
      li.children.push(new DOMTextNode(name, true, li));
      const del = button('Delete', xpath);
      del.parent = li;
      li.children.push(del);
      return del;
    };
    const b = row('Invoice B', 'ul/li[2]/button');
    // A was removed: C now sits at B's old path, but its row says C
    const c = row('Invoice C', 'ul/li[2]/button');
    const bMoved = row('Invoice B', 'ul/li[1]/button');
    const seen = mapOf(row('Invoice A', 'ul/li[1]/button'), b, row('Invoice C', 'ul/li[3]/button'));
    expect(sameIn(b, mapOf(bMoved, c), seen)).toEqual({ node: bMoved, refound: true });
    expect(sameIn(b, mapOf(c), seen)).toBeNull();
  });

  it('will not guess between look-alikes with nothing to tell them apart', () => {
    const before = button('Delete', 'a');
    expect(findSameElement(before, mapOf(button('Delete', 'b'), button('Delete', 'c')))).toBeNull();
  });

  it('prefers the element at the same path when it is still the same control', () => {
    const before = button('Save', 'html/body/button');
    const samePath = button('Save', 'html/body/button');
    const result = sameIn(before, mapOf(button('Cancel', 'html/body/div/button'), samePath));
    expect(result).toEqual({ node: samePath, refound: false });
  });

  it('does not take whatever now sits at the old path', () => {
    const before = button('Open report', 'html/body/div/button');
    const other = button('Dismiss update', 'html/body/div/button');
    const moved = button('Open report', 'html/body/div/ul/button');
    expect(sameIn(before, mapOf(other, moved))).toEqual({ node: moved, refound: true });
  });
});

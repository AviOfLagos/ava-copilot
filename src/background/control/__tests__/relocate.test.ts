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

  it('takes the nearest of several look-alikes only when it is clearly nearest', () => {
    const before = button('Open', 'a', {}, { x: 100, y: 100 });
    const near = button('Open', 'b', {}, { x: 100, y: 110 });
    const far = button('Open', 'c', {}, { x: 100, y: 400 });
    expect(findSameElement(before, mapOf(far, near))).toBe(near);
    const alsoNear = button('Open', 'd', {}, { x: 100, y: 90 });
    expect(findSameElement(before, mapOf(near, alsoNear))).toBeNull();
  });

  it('will not guess between look-alikes it cannot place', () => {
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

// Drag and wheel scrolling with real input, the way Claude's own browser tools do it (#267).
//
// Drag: the mouse is pressed on the source, moved in steps and released on the target, which is what sliders,
// sortable lists and canvas editors listen for. HTML5 drag and drop (`draggable="true"`) is not started by
// synthetic CDP mouse input in every Chrome, so when the source is draggable and no `drop` reached the page, the
// drag-and-drop events are dispatched once more in the page with one shared DataTransfer, as a person's drag
// would deliver them.
//
// Scroll: a wheel turn at a point scrolls whatever is under it, sideways too: a carousel, a feed in a box, a map.
// Whether anything moved is read back, and an element that ignores the wheel is scrolled directly.
import type { Page as PuppeteerPage } from 'puppeteer-core/internal/api/Page.js';
import type { ElementHandle } from 'puppeteer-core/internal/api/ElementHandle.js';
import { waitForActionable } from './actionable';

export interface Point {
  x: number;
  y: number;
}

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

/** Where an element's centre is in the top page's viewport, scrolling it into view when needed. */
async function centerOf(handle: ElementHandle<Element>): Promise<Point> {
  await waitForActionable(handle);
  const box = await handle.boundingBox();
  if (!box) throw new Error('The element has no box on the page.');
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

/** In the page: counts drops from now on. Self-contained. */
function watchDrops(el: Element): void {
  const win = el.ownerDocument.defaultView as (Window & { __avaDrops?: number }) | null;
  if (!win) return;
  win.__avaDrops = 0;
  win.addEventListener('drop', () => (win.__avaDrops = (win.__avaDrops ?? 0) + 1), { capture: true, once: true });
}

/** In the page: how many drops reached it, and whether the source takes part in HTML5 drag and drop. */
function readDrops(el: Element): { drops: number; draggable: boolean } {
  const win = el.ownerDocument.defaultView as (Window & { __avaDrops?: number }) | null;
  const drops = win?.__avaDrops ?? 0;
  if (win) delete win.__avaDrops;
  return { drops, draggable: el.closest('[draggable="true"]') !== null };
}

/** In the page: HTML5 drag and drop from `el` to whatever is at `point` (viewport of el's frame). Self-contained. */
function html5Drag(el: Element, point: { x: number; y: number }): string {
  const source = (el.closest('[draggable="true"]') as Element | null) ?? el;
  const target = el.ownerDocument.elementFromPoint(point.x, point.y);
  if (!target) return 'no element at the drop point';
  const data = new DataTransfer();
  const fire = (node: Element, type: string, x: number, y: number) =>
    node.dispatchEvent(
      new DragEvent(type, {
        bubbles: true,
        cancelable: true,
        composed: true,
        dataTransfer: data,
        clientX: x,
        clientY: y,
      }),
    );
  const from = source.getBoundingClientRect();
  const fx = from.left + from.width / 2;
  const fy = from.top + from.height / 2;
  fire(source, 'dragstart', fx, fy);
  fire(source, 'drag', fx, fy);
  fire(target, 'dragenter', point.x, point.y);
  fire(target, 'dragover', point.x, point.y);
  fire(target, 'drop', point.x, point.y);
  fire(source, 'dragend', point.x, point.y);
  return '';
}

export interface DragResult {
  /** 'mouse': the page took the real mouse drag. 'html5': the drag-and-drop events were dispatched in the page. */
  via: 'mouse' | 'html5';
}

/**
 * Drags `source` to the centre of `target`, or by an offset from where it starts.
 * Both ends must be on screen at once: a drag cannot scroll the page on the way.
 */
export async function dragAndDrop(
  page: PuppeteerPage,
  source: ElementHandle<Element>,
  to: { target: ElementHandle<Element> } | { offset: Point },
): Promise<DragResult> {
  let start = await centerOf(source);
  let end: Point;
  if ('target' in to) {
    // Bringing the target into view may scroll the source out of it
    end = await centerOf(to.target);
    const box = await source.boundingBox();
    const view = await page.evaluate(() => ({ width: window.innerWidth, height: window.innerHeight }));
    if (!box || box.y < 0 || box.y + box.height > view.height || box.x < 0 || box.x + box.width > view.width) {
      throw new Error('The two elements are too far apart to be on screen together, so they cannot be dragged.');
    }
    start = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  } else {
    end = { x: start.x + to.offset.x, y: start.y + to.offset.y };
  }

  await source.evaluate(watchDrops);
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  // A few steps, so pages that need movement past a threshold before a drag starts see it
  const steps = 8;
  for (let i = 1; i <= steps; i++) {
    await page.mouse.move(start.x + ((end.x - start.x) * i) / steps, start.y + ((end.y - start.y) * i) / steps);
    await sleep(16);
  }
  await page.mouse.up();
  await sleep(100);

  const { drops, draggable } = await source.evaluate(readDrops);
  if (!draggable || drops > 0) return { via: 'mouse' };

  // HTML5 drag and drop the real mouse did not start: deliver its events. The point is in the source's frame.
  const sourceBox = await source.boundingBox();
  const local = await source.evaluate(el => {
    const rect = el.getBoundingClientRect();
    return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
  });
  const point = sourceBox
    ? {
        x: local.x + (end.x - (sourceBox.x + sourceBox.width / 2)),
        y: local.y + (end.y - (sourceBox.y + sourceBox.height / 2)),
      }
    : end;
  const problem = await source.evaluate(html5Drag, point);
  if (problem) throw new Error(`The drag could not be finished: ${problem}.`);
  return { via: 'html5' };
}

/**
 * In the page: the element a person would point at for `needle`: visible, its label or its own text equal to the
 * needle (or else containing it), the smallest such. Drop zones and scroll boxes are rarely clickable, so they have
 * no index in the page state; they are named by what they show. Self-contained.
 */
export function findByText(needle: string): Element | null {
  const want = needle.replace(/\s+/g, ' ').trim().toLowerCase();
  if (!want) return null;
  let best: { el: Element; exact: boolean; area: number } | null = null;
  for (const el of Array.from(document.body.querySelectorAll('*'))) {
    if (['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE'].includes(el.tagName)) continue;
    const rect = el.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) continue;
    const style = getComputedStyle(el);
    if (style.visibility === 'hidden' || style.display === 'none') continue;
    const label = (el.getAttribute('aria-label') ?? '').replace(/\s+/g, ' ').trim().toLowerCase();
    // Own text: the text of the element's direct text nodes
    const own = Array.from(el.childNodes)
      .filter(node => node.nodeType === Node.TEXT_NODE)
      .map(node => node.textContent ?? '')
      .join(' ')
      .replace(/\s+/g, ' ')
      .trim()
      .toLowerCase();
    const exact = label === want || own === want;
    const contains = exact || label.includes(want) || own.includes(want);
    if (!contains) continue;
    const area = rect.width * rect.height;
    if (!best || (exact && !best.exact) || (exact === best.exact && area < best.area)) best = { el, exact, area };
  }
  return best ? best.el : null;
}

/** The element on the page for `text`, as an element handle, or null. */
export async function elementByText(page: PuppeteerPage, text: string): Promise<ElementHandle<Element> | null> {
  const handle = await page.evaluateHandle(findByText, text);
  const element = handle.asElement() as ElementHandle<Element> | null;
  if (!element) await handle.dispose();
  return element;
}

export type Direction = 'up' | 'down' | 'left' | 'right';

/** In the page: the scroll positions of the window and of every scrollable ancestor of `el`. Self-contained. */
function readScroll(el: Element | null): number[] {
  const doc = el ? el.ownerDocument : document;
  const win = doc.defaultView ?? window;
  const positions = [win.scrollX, win.scrollY];
  for (let node: Element | null = el; node; node = node.parentElement) {
    positions.push(node.scrollLeft, node.scrollTop);
  }
  return positions;
}

/** In the page: scrolls `el`, or its nearest ancestor that scrolls on that axis, by dx/dy. Self-contained. */
function scrollDirectly(el: Element, delta: { dx: number; dy: number }): boolean {
  const sideways = delta.dx !== 0;
  for (let node: Element | null = el; node; node = node.parentElement) {
    const style = getComputedStyle(node);
    const overflow = sideways ? style.overflowX : style.overflowY;
    const room = sideways ? node.scrollWidth > node.clientWidth : node.scrollHeight > node.clientHeight;
    if (room && /(auto|scroll|overlay)/.test(overflow)) {
      const before = sideways ? node.scrollLeft : node.scrollTop;
      node.scrollBy({ left: delta.dx, top: delta.dy, behavior: 'instant' as ScrollBehavior });
      return (sideways ? node.scrollLeft : node.scrollTop) !== before;
    }
  }
  const win = el.ownerDocument.defaultView ?? window;
  const before = sideways ? win.scrollX : win.scrollY;
  win.scrollBy({ left: delta.dx, top: delta.dy, behavior: 'instant' as ScrollBehavior });
  return (sideways ? win.scrollX : win.scrollY) !== before;
}

/** Pixels per wheel tick, as Claude's scroll tool counts them. */
export const TICK_PX = 100;

/**
 * Turns the wheel `ticks` times at an element (or the middle of the page) and says whether anything moved.
 * An element that ignores the wheel is scrolled directly.
 */
export async function scrollWheel(
  page: PuppeteerPage,
  direction: Direction,
  ticks: number,
  handle: ElementHandle<Element> | null,
): Promise<{ moved: boolean }> {
  const px = Math.max(1, ticks) * TICK_PX;
  const dx = direction === 'left' ? -px : direction === 'right' ? px : 0;
  const dy = direction === 'up' ? -px : direction === 'down' ? px : 0;

  let point: Point;
  if (handle) {
    await handle.evaluate(el => el.scrollIntoView({ block: 'nearest', inline: 'nearest' }));
    const box = await handle.boundingBox();
    if (!box) throw new Error('The element has no box on the page.');
    point = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  } else {
    point = await page.evaluate(() => ({ x: window.innerWidth / 2, y: window.innerHeight / 2 }));
  }

  const read = () => (handle ? handle.evaluate(readScroll) : page.evaluate(readScroll, null));
  const before = await read();
  await page.mouse.move(point.x, point.y);
  await page.mouse.wheel({ deltaX: dx, deltaY: dy });
  await sleep(200);
  const after = await read();
  if (after.some((value, i) => value !== before[i])) return { moved: true };
  if (handle) return { moved: await handle.evaluate(scrollDirectly, { dx, dy }) };
  return { moved: false };
}

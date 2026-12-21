import { describe, expect, it } from 'vitest';
import { markAway } from '../away';

describe('markAway', () => {
  it('marks the page while his window is not the one in front, and stops when asked', () => {
    let focused = true;
    const attrs = new Set<string>();
    const root = { toggleAttribute: (name: string, on: boolean) => (on ? attrs.add(name) : attrs.delete(name)) };
    const listeners = new Map<string, () => void>();
    const win = {
      addEventListener: (type: string, listener: () => void) => listeners.set(type, listener),
      removeEventListener: (type: string) => listeners.delete(type),
    };
    const stop = markAway(root, win, () => focused);
    expect(attrs.has('data-away')).toBe(false);
    focused = false;
    listeners.get('blur')!();
    expect(attrs.has('data-away')).toBe(true);
    focused = true;
    listeners.get('focus')!();
    expect(attrs.has('data-away')).toBe(false);
    stop();
    expect(listeners.size).toBe(0);
  });

  it('starts marked when the window opens behind his others', () => {
    const attrs = new Set<string>();
    markAway(
      { toggleAttribute: (name: string, on: boolean) => (on ? attrs.add(name) : attrs.delete(name)) },
      { addEventListener: () => undefined, removeEventListener: () => undefined },
      () => false,
    );
    expect(attrs.has('data-away')).toBe(true);
  });
});

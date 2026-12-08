import { describe, expect, it } from 'vitest';
import { nextTextScale, zoomFactor } from '../../shared/text-size';

describe('⌘= / ⌘− / ⌘0 move Text size, not a hidden page zoom (hand QA 2026-12-08)', () => {
  it('steps through the Text size steps and resets to 100%', () => {
    expect(nextTextScale(100, { step: 1 })).toBe(110);
    expect(nextTextScale(85, { step: -1 })).toBe(85);
    expect(nextTextScale(130, { step: 1 })).toBe(130);
    expect(nextTextScale(120, { reset: true })).toBe(100);
  });

  it('folds a page zoom left from before into Text size, keeping the size on screen', () => {
    // What the real window had: Text size 85% under a page zoom of level 1.5 (×1.31) — about 111% on screen
    expect(nextTextScale(85, { fold: zoomFactor(1.5) })).toBe(110);
    expect(nextTextScale(100, { fold: zoomFactor(-1) })).toBe(85);
    expect(nextTextScale(100, { fold: zoomFactor(3) })).toBe(130);
    expect(nextTextScale(100, { fold: Number.NaN })).toBe(100);
    expect(nextTextScale(100, { fold: 0 })).toBe(100);
    // "A fold waits" changes nothing by itself: the window takes the factor once
    expect(nextTextScale(85, { pending: true })).toBe(85);
  });
});

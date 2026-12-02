import { describe, expect, it } from 'vitest';
import { EchoGuard, isEcho } from '../voice/echo';

describe('her own words heard back', () => {
  const said = ['Sure. I found three flights to Lisbon on Friday morning.', 'The first leaves at 7:40.'];

  it('drops a transcript that is her words, whole or in part', () => {
    expect(isEcho('I found three flights to Lisbon', said)).toBe(true);
    expect(isEcho('three flights to lisbon on friday', said)).toBe(true);
    expect(isEcho('Sure.', said)).toBe(true);
    expect(isEcho('the first leaves at', said)).toBe(true);
  });

  it('keeps his words, even when they repeat some of hers', () => {
    expect(isEcho('book the Friday one please', said)).toBe(false);
    expect(isEcho('what about flights on Saturday instead', said)).toBe(false);
    expect(isEcho('stop', ['Stop the music, then stop.'])).toBe(false);
    expect(isEcho('wait', said)).toBe(false);
    expect(isEcho('hello', [])).toBe(false);
  });
});

describe('the echo guard', () => {
  it('starts cautious, learns how much of her reaches the microphone, and holds him to well above it', () => {
    const guard = new EchoGuard();
    guard.push(0.2);
    // Nothing learned: her voice could be at the microphone at up to 0.6 of its level
    expect(guard.threshold(0.01)).toBeCloseTo(0.36);
    for (let i = 0; i < 40; i++) {
      guard.push(0.2);
      guard.learn(0.01, 1);
    }
    expect(guard.share).toBeCloseTo(0.05, 2);
    expect(guard.threshold(0.01)).toBeCloseTo(0.03, 2);
    // Silent: the room's own bar
    guard.push(0);
    guard.push(0);
    expect(guard.threshold(0.01)).toBe(0.02);
  });

  it('a louder echo raises the bar at once', () => {
    const guard = new EchoGuard();
    for (let i = 0; i < 40; i++) {
      guard.push(0.2);
      guard.learn(0.01, 1);
    }
    guard.learn(0.1, 1);
    expect(guard.share).toBeCloseTo(0.5);
  });

  it('does not learn from a voice near the bar (his quiet start), so he is not locked out', () => {
    const guard = new EchoGuard();
    guard.push(0.2);
    const bar = guard.threshold(0.01);
    guard.learn(0.3, bar);
    expect(guard.share).toBeCloseTo(0.6);
  });
});

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  FLOOR_PREFS_EVENT,
  floorPauseMinutes,
  mutedAgents,
  setAgentMuted,
  setFloorPauseMinutes,
} from '../voice/floor-prefs';
import { Floor } from '../voice/floor';
import type { FloorLine } from '../voice/floor';

const store = new Map<string, string>();
const events: string[] = [];

beforeEach(() => {
  store.clear();
  events.length = 0;
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
    removeItem: (k: string) => void store.delete(k),
  });
  vi.stubGlobal('window', { dispatchEvent: (e: Event) => void events.push(e.type) });
  vi.stubGlobal(
    'Event',
    class {
      constructor(public type: string) {}
    },
  );
});
afterEach(() => vi.unstubAllGlobals());

describe('what he chose about the floor (#45)', () => {
  it('waits two minutes by default, and keeps his choice, including no wait', () => {
    expect(floorPauseMinutes()).toBe(2);
    setFloorPauseMinutes(5);
    expect(floorPauseMinutes()).toBe(5);
    setFloorPauseMinutes(0);
    expect(floorPauseMinutes()).toBe(0);
    expect(events).toEqual([FLOOR_PREFS_EVENT, FLOOR_PREFS_EVENT]);
  });

  it('keeps who is muted, and survives a broken record', () => {
    setAgentMuted('scout', true);
    setAgentMuted('scribe', true);
    setAgentMuted('scout', false);
    expect(mutedAgents()).toEqual(['scribe']);
    store.set('ava.floorMuted', '{nope');
    expect(mutedAgents()).toEqual([]);
  });
});

describe('every control, with two agents talking (#45)', () => {
  it('never lets two voices overlap through a whole busy run', () => {
    let clock = 0;
    let voices = 0;
    let peak = 0;
    const ends: (() => void)[] = [];
    const floor = new Floor(
      (_line, done) => {
        voices += 1;
        peak = Math.max(peak, voices);
        ends.push(() => {
          voices -= 1;
          done();
        });
      },
      () => {
        voices = 0;
      },
      () => clock,
      1000,
    );
    const say = (id: string, name: string, kind: FloorLine['kind']) =>
      floor.say({ id, text: id, kind, source: { id: name, name } });
    say('a1', 'scout', 'update');
    say('b1', 'scribe', 'update');
    say('a2', 'scout', 'update');
    say('q', 'scribe', 'ask');
    floor.skip();
    floor.setMode('quiet');
    say('held', 'scout', 'update');
    floor.setMode('talk');
    clock = 5000;
    floor.pump();
    while (ends.length) ends.shift()!();
    expect(peak).toBe(1);
    expect(floor.captions.find(c => c.id === 'held')?.spoken).toBe(false);
  });
});

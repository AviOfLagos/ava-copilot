import { describe, expect, it } from 'vitest';
import { Floor } from '../voice/floor';
import type { FloorLine } from '../voice/floor';

const ava = { id: 'ava', name: 'Ava' };
const scout = { id: 'scout', name: 'Scout', color: '#09f' };
const scribe = { id: 'scribe', name: 'Scribe' };
let n = 0;
const line = (source = ava, kind: FloorLine['kind'] = 'answer', extra: Partial<FloorLine> = {}): FloorLine => ({
  id: `l${(n += 1)}`,
  source,
  kind,
  text: 'hello',
  ...extra,
});

function setup(handoff = 1000) {
  const state = { t: 0, playing: [] as FloorLine[], stops: 0, finish: [] as (() => void)[] };
  const floor = new Floor(
    (l, done) => {
      state.playing.push(l);
      state.finish.push(done);
    },
    () => {
      state.stops += 1;
    },
    () => state.t,
    handoff,
  );
  const end = () => state.finish[state.finish.length - 1]();
  const nowSaying = () => floor.view().speaking?.id ?? null;
  return { floor, state, end, nowSaying };
}

describe('the floor: one voice at a time (#45)', () => {
  it('never plays two lines at once; the second waits for the first to end', () => {
    const { floor, state, end } = setup();
    const a = line(scout, 'update');
    const b = line(scribe, 'update');
    floor.say(a);
    floor.say(b);
    expect(state.playing).toEqual([a]);
    end();
    // Another agent waits for his reply or the pause after one spoke
    expect(state.playing).toEqual([a]);
    state.t = 1000;
    floor.pump();
    expect(state.playing).toEqual([a, b]);
  });

  it('orders by need: a request for his click, then an answer, then an update', () => {
    const { floor, state, end } = setup();
    const first = line(ava, 'answer');
    floor.say(first);
    const update = line(ava, 'update');
    const answer = line(ava, 'answer');
    const ask = line(ava, 'ask');
    floor.say(update);
    floor.say(answer);
    floor.say(ask);
    end();
    end();
    end();
    expect(state.playing.map(l => l.id)).toEqual([first.id, ask.id, answer.id, update.id]);
  });

  it('lets the next agent in once he replies, without waiting for the pause', () => {
    const { floor, state, end } = setup(60_000);
    floor.say(line(scout, 'update'));
    const b = line(scribe, 'update');
    floor.say(b);
    end();
    expect(state.playing).toHaveLength(1);
    expect(floor.wakeInMs()).toBe(60_000);
    floor.userReplied();
    expect(state.playing.at(-1)).toBe(b);
  });

  it('the same agent carries on, and a request for his click is never held', () => {
    const { floor, state, end } = setup(60_000);
    floor.say(line(scout, 'update'));
    end();
    const more = line(scout, 'update');
    floor.say(more);
    end();
    const ask = line(scribe, 'ask');
    floor.say(ask);
    expect(state.playing.slice(-2)).toEqual([more, ask]);
  });

  it('Stop silences the speaker and pauses the queue until he resumes', () => {
    const { floor, state, nowSaying } = setup();
    const a = line();
    const b = line();
    floor.say(a);
    floor.say(b);
    floor.stop();
    expect(state.stops).toBe(1);
    expect(nowSaying()).toBeNull();
    expect(floor.view().paused).toBe(true);
    floor.say(line());
    expect(state.playing).toEqual([a]);
    floor.resume();
    expect(state.playing).toHaveLength(2);
    expect(state.playing[1]).toBe(b);
  });

  it('his next message ends Stop: the queue carries on', () => {
    const { floor, state } = setup();
    floor.say(line());
    floor.stop();
    floor.userReplied();
    const next = line();
    floor.say(next);
    expect(state.playing.at(-1)).toBe(next);
  });

  it('Skip moves to the next in the queue', () => {
    const { floor, state, nowSaying } = setup();
    const a = line();
    const b = line();
    floor.say(a);
    floor.say(b);
    floor.skip();
    expect(state.stops).toBe(1);
    expect(nowSaying()).toBe(b.id);
  });

  it('Quiet and Do not disturb speak nothing but still caption; leaving them speaks again', () => {
    const { floor, state } = setup();
    floor.setMode('quiet');
    const held = line(scout, 'update');
    floor.say(held);
    expect(state.playing).toHaveLength(0);
    expect(floor.captions.at(-1)).toMatchObject({ id: held.id, spoken: false });
    floor.setMode('dnd');
    floor.setMode('talk');
    const next = line();
    floor.say(next);
    expect(state.playing).toEqual([next]);
    expect(floor.captions.at(-1)).toMatchObject({ id: next.id, spoken: true });
  });

  it('going quiet stops what is playing and drops the queue to captions', () => {
    const { floor, state } = setup();
    floor.say(line());
    const waiting = line();
    floor.say(waiting);
    floor.setMode('quiet');
    expect(state.stops).toBe(1);
    expect(floor.view().waiting).toHaveLength(0);
    expect(floor.captions.find(c => c.id === waiting.id)?.spoken).toBe(false);
  });

  it('muting an agent silences it, even mid-line, and others still speak', () => {
    const { floor, state, nowSaying } = setup();
    const a = line(scout, 'update');
    floor.say(a);
    floor.mute('scout', true);
    expect(state.stops).toBe(1);
    expect(nowSaying()).toBeNull();
    floor.say(line(scout, 'update'));
    expect(state.playing).toHaveLength(1);
    const b = line(scribe, 'update');
    floor.say(b);
    expect(nowSaying()).toBe(b.id);
    floor.mute('scout', false);
    floor.say(line(scout, 'ask'));
    expect(floor.view().waiting).toHaveLength(1);
  });

  it('a line he asked for plays at once, whatever the mode, mute or pause', () => {
    const { floor, nowSaying } = setup();
    floor.say(line(scout, 'update'));
    floor.setMode('quiet');
    floor.mute('scout', true);
    floor.stop();
    const asked = line(scout, 'answer', { requested: true });
    floor.say(asked);
    expect(nowSaying()).toBe(asked.id);
  });

  it('a replay after Stop plays that line only, keeps the queue held, and does not double the caption', () => {
    const { floor, state, end } = setup();
    floor.setMode('quiet');
    const held = line(scout, 'update');
    floor.say(held);
    floor.setMode('talk');
    floor.stop();
    floor.say({ ...held, requested: true });
    expect(state.playing.at(-1)?.id).toBe(held.id);
    end();
    expect(floor.view().paused).toBe(true);
    expect(floor.captions.filter(c => c.id === held.id)).toHaveLength(1);
    expect(floor.captions.find(c => c.id === held.id)?.spoken).toBe(true);
  });

  it('a stopped line ending late does not start the next one twice', () => {
    const { floor, state } = setup();
    floor.say(line());
    const first = state.finish[0];
    floor.say(line());
    floor.skip();
    first();
    expect(state.playing).toHaveLength(2);
  });
});

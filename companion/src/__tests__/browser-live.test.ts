import { describe, expect, it } from 'vitest';
import { BrowserHands } from '../assistant/capabilities/browser';
import { Capabilities } from '../assistant/capabilities/capability';

const PROGRESS = {
  status: 'running' as const,
  activity: 'Reading the page',
  steps: ['Opened the weather site'],
  page: { title: 'Weather', site: 'weather.example' },
  thumb: null,
};

function setup() {
  let now = 1_000;
  const hands = new BrowserHands(() => now);
  const registry = new Capabilities();
  registry.register(hands.capability());
  return { hands, registry, tick: (ms: number) => (now += ms) };
}

describe('the app’s live browser card', () => {
  it('shows a task of its own conversation, with how it goes once the browser took it', async () => {
    const { hands, registry } = setup();
    hands.pull();
    void registry.run(
      'browser',
      { task: 'Read the weather' },
      { signal: new AbortController().signal, conversation: 'dc_a' },
    );
    expect(hands.live('dc_a')).toEqual([expect.objectContaining({ task: 'Read the weather', progress: null })]);
    expect(hands.live('dc_b')).toEqual([]);
    const [task] = hands.pull().tasks;
    hands.progress([
      { id: task.id, progress: PROGRESS },
      { id: 'bt_unknownxyz', progress: PROGRESS },
    ]);
    expect(hands.live('dc_a')[0].progress).toEqual(PROGRESS);
    hands.done(task.id, { ok: true, answer: 'Sunny' });
    expect(hands.live('dc_a')).toEqual([]);
  });

  it('takes his Stop at once, tells the model it was him, and stops the browser’s chat', async () => {
    const { hands, registry } = setup();
    hands.pull();
    const answer = registry.run(
      'browser',
      { task: 'Read the news' },
      { signal: new AbortController().signal, conversation: 'c' },
    );
    const [task] = hands.pull().tasks;
    expect(hands.command(task.id, 'stop')).toBe(true);
    expect(await answer).toEqual({ ok: false, answer: expect.stringMatching(/stopped this browser task himself/) });
    expect(hands.pull().cancelled).toEqual([task.id]);
    expect(hands.command(task.id, 'stop')).toBe(false);
  });

  it('sends pause, go on and show with the next pull, once, and shows a pause at once', async () => {
    const { hands, registry } = setup();
    hands.pull();
    void registry.run(
      'browser',
      { task: 'Fill the form' },
      { signal: new AbortController().signal, conversation: 'c' },
    );
    const [task] = hands.pull().tasks;
    hands.progress([{ id: task.id, progress: PROGRESS }]);
    hands.command(task.id, 'pause');
    hands.command(task.id, 'show');
    expect(hands.live('c')[0].progress?.status).toBe('paused');
    expect(hands.pull().commands).toEqual([
      { id: task.id, command: 'pause' },
      { id: task.id, command: 'show' },
    ]);
    expect(hands.pull().commands).toEqual([]);
    // Pause then go on before a pull: only the last one goes
    hands.command(task.id, 'pause');
    hands.command(task.id, 'resume');
    expect(hands.pull().commands).toEqual([{ id: task.id, command: 'resume' }]);
  });

  it('offers to open the browser in a conversation that needed it while it was away, until it is back', async () => {
    const { hands, registry, tick } = setup();
    expect(hands.needed('c')).toBe(false);
    const result = await registry.run(
      'browser',
      { task: 'Read it' },
      { signal: new AbortController().signal, conversation: 'c' },
    );
    expect(result.answer).toMatch(/not connected: open Brave/);
    expect(hands.needed('c')).toBe(true);
    expect(hands.needed('other')).toBe(false);
    hands.pull();
    expect(hands.needed('c')).toBe(false);
    tick(20_000);
    expect(hands.needed('c')).toBe(true);
    tick(31 * 60_000);
    expect(hands.needed('c')).toBe(false);
  });

  it('leaves a task he paused to him when Ava stops waiting, but stops it when he says Stop', async () => {
    const { hands, registry } = setup();
    hands.pull();
    const turn = new AbortController();
    const answer = registry.run('browser', { task: 'Book it' }, { signal: turn.signal, conversation: 'c' });
    const [task] = hands.pull().tasks;
    hands.command(task.id, 'pause');
    turn.abort();
    expect((await answer).ok).toBe(false);
    expect(hands.pull().cancelled).toEqual([]);

    const again = registry.run(
      'browser',
      { task: 'Book it' },
      { signal: new AbortController().signal, conversation: 'c' },
    );
    const [second] = hands.pull().tasks;
    hands.command(second.id, 'pause');
    hands.command(second.id, 'stop');
    await again;
    expect(hands.pull().cancelled).toEqual([second.id]);
  });
});

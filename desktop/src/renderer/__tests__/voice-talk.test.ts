import { describe, expect, it, vi } from 'vitest';
import { TalkLoop } from '../voice/talk';
import type { TalkPhase } from '../voice/talk';

// 128 ms frames at 16 kHz
const FRAME = 2048;
const loud = (amp = 0.2) => Float32Array.from({ length: FRAME }, (_, i) => amp * Math.sin(i / 3));
const quiet = () => new Float32Array(FRAME).fill(0.0005);

function setup(transcribed: string | Error = 'hello ava') {
  const phases: TalkPhase[] = [];
  const timers: Array<() => void> = [];
  const deps = {
    transcribe: vi.fn(async () => {
      if (transcribed instanceof Error) throw transcribed;
      return transcribed;
    }),
    send: vi.fn(),
    stopSpeaking: vi.fn(),
    onPhase: (phase: TalkPhase) => void phases.push(phase),
    onError: vi.fn(),
    later: (run: () => void) => void timers.push(run),
  };
  const loop = new TalkLoop(deps);
  return { loop, deps, phases, timers };
}

const feed = (loop: TalkLoop, frames: Float32Array[], playing = false) =>
  frames.forEach(frame => loop.frame(frame, playing));
const settle = () => new Promise(resolve => setTimeout(resolve, 0));
// He says something for about a second, then is quiet for over a second
const utterance = () => [
  ...Array(4).fill(0).map(quiet),
  ...Array(8)
    .fill(0)
    .map(() => loud()),
  ...Array(10).fill(0).map(quiet),
];

describe('talking with Ava', () => {
  it('hears him out, writes it down, sends it, and listens again after her answer is read', async () => {
    const { loop, deps, phases } = setup();
    loop.start();
    feed(loop, utterance());
    await settle();
    expect(deps.transcribe).toHaveBeenCalledTimes(1);
    expect((deps.transcribe.mock.calls[0] as unknown as [Float32Array])[0].length).toBeGreaterThan(8 * FRAME);
    expect(deps.send).toHaveBeenCalledWith('hello ava');
    expect(loop.current).toBe('waiting');
    // Nothing he says while she thinks is taken
    feed(loop, utterance());
    expect(deps.transcribe).toHaveBeenCalledTimes(1);
    loop.speechStarted();
    loop.speechEnded();
    expect(phases).toEqual(['listening', 'hearing', 'writing', 'waiting', 'speaking', 'listening']);
  });

  it('stops her when he talks over her, but not for her own quieter voice', () => {
    const { loop, deps } = setup();
    loop.start();
    feed(loop, utterance());
    return settle().then(() => {
      loop.speechStarted();
      // Her voice through the speakers: louder than the room, quieter than him talking over her
      feed(
        loop,
        Array(10)
          .fill(0)
          .map(() => loud(0.03)),
        true,
      );
      expect(deps.stopSpeaking).not.toHaveBeenCalled();
      expect(loop.current).toBe('speaking');
      feed(
        loop,
        Array(5)
          .fill(0)
          .map(() => loud(0.3)),
        true,
      );
      expect(deps.stopSpeaking).toHaveBeenCalledTimes(1);
      expect(loop.current).toBe('hearing');
      // Her stopping does not throw his turn away
      loop.speechEnded();
      expect(loop.current).toBe('hearing');
    });
  });

  it('listens again when the answer is not read (an error), and ignores a knock', async () => {
    const { loop, deps, timers } = setup();
    loop.start();
    feed(loop, [quiet(), quiet(), loud(), ...Array(10).fill(0).map(quiet)]);
    await settle();
    expect(deps.transcribe).not.toHaveBeenCalled();
    expect(loop.current).toBe('listening');
    feed(loop, utterance());
    await settle();
    loop.answered();
    timers.forEach(run => run());
    expect(loop.current).toBe('listening');
  });

  it('says why when it cannot write it down, sends nothing empty, and Stop drops a late result', async () => {
    const failing = setup(new Error('The speech model is not on this Mac yet.'));
    failing.loop.start();
    feed(failing.loop, utterance());
    await settle();
    expect(failing.deps.onError).toHaveBeenCalledWith('The speech model is not on this Mac yet.');
    expect(failing.loop.current).toBe('listening');

    const empty = setup('  ');
    empty.loop.start();
    feed(empty.loop, utterance());
    await settle();
    expect(empty.deps.send).not.toHaveBeenCalled();

    const late = setup();
    late.loop.start();
    feed(late.loop, utterance());
    late.loop.stop();
    await settle();
    expect(late.deps.send).not.toHaveBeenCalled();
    expect(late.loop.current).toBe('off');
  });

  it('stops her voice when he stops while she speaks', async () => {
    const { loop, deps } = setup();
    loop.start();
    feed(loop, utterance());
    await settle();
    loop.speechStarted();
    loop.stop();
    expect(deps.stopSpeaking).toHaveBeenCalledTimes(1);
    expect(loop.current).toBe('off');
  });

  it('does not take her voice for his when an answer is read while it listens (one he typed, one that came late)', () => {
    const { loop, deps } = setup();
    loop.start();
    loop.speechStarted();
    expect(loop.current).toBe('speaking');
    feed(
      loop,
      Array(20)
        .fill(0)
        .map(() => loud(0.03)),
      true,
    );
    expect(deps.transcribe).not.toHaveBeenCalled();
    loop.speechEnded();
    expect(loop.current).toBe('listening');
  });
});

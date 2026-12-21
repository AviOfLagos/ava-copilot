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

  // The bug Avi saw: the Mac voice is played by macOS, outside the window, so the echo canceller never hears it and
  // her voice reaches the microphone loud. It was taken for him talking over her, written down, and sent as his.
  it('never writes her own voice down as his, from speakers with no headphones', async () => {
    const herWords = 'Sure. I found three flights to Lisbon on Friday morning.';
    const { loop, deps } = setup(herWords);
    Object.assign(deps, {
      spokenRecently: () => [herWords],
      pauseSpeaking: vi.fn(() => true),
      resumeSpeaking: vi.fn(),
    });
    loop.start();
    loop.speechStarted();
    // Her voice at the microphone, louder than the old bar for talking over her, for two seconds, then her pause
    feed(
      loop,
      Array(16)
        .fill(0)
        .map(() => loud(0.08)),
      true,
    );
    feed(loop, Array(10).fill(0).map(quiet), true);
    await settle();
    expect(deps.send).not.toHaveBeenCalled();
    expect(deps.stopSpeaking).not.toHaveBeenCalled();
  });

  describe('with her level known (her voice played by the window)', () => {
    // Her voice plays at 0.15; what reaches the microphone after the echo canceller is a fifth of it
    const HER = 0.15;
    const echoFrame = () => loud(HER * 0.2);
    const herVoice = (loop: TalkLoop, frames: number) =>
      Array.from({ length: frames }).forEach(() => loop.frame(echoFrame(), true, HER));

    function talking(transcribed: string) {
      const herWords = 'Here is the plan for today. First the standup, then the review.';
      const made = setup(transcribed);
      const extra = {
        spokenRecently: vi.fn(() => [herWords]),
        pauseSpeaking: vi.fn(() => true),
        resumeSpeaking: vi.fn(),
      };
      Object.assign(made.deps, extra);
      made.loop.start();
      made.loop.speechStarted();
      return { ...made, ...extra };
    }

    it('learns how loud her echo is and never takes it for him', async () => {
      const { loop, deps, pauseSpeaking } = talking('anything');
      herVoice(loop, 60);
      await settle();
      expect(pauseSpeaking).not.toHaveBeenCalled();
      expect(deps.transcribe).not.toHaveBeenCalled();
      expect(loop.current).toBe('speaking');
    });

    it('pauses her when he talks over her, then stops her and sends his words', async () => {
      const { loop, deps, pauseSpeaking } = talking('wait, move the review to Friday');
      herVoice(loop, 20);
      // He talks over her, much louder than her echo
      Array.from({ length: 6 }).forEach(() => loop.frame(loud(0.3), true, HER));
      expect(pauseSpeaking).toHaveBeenCalledTimes(1);
      expect(deps.stopSpeaking).not.toHaveBeenCalled();
      expect(loop.current).toBe('hearing');
      // She is paused now: silence from her, his pause ends the turn
      feed(loop, Array(10).fill(0).map(quiet), false);
      await settle();
      expect(deps.stopSpeaking).toHaveBeenCalledTimes(1);
      expect(deps.send).toHaveBeenCalledWith('wait, move the review to Friday');
      // His first word is kept: the frames from before she paused are in what was written down
      const samples = (deps.transcribe.mock.calls[0] as unknown as [Float32Array])[0];
      expect(samples.length).toBeGreaterThanOrEqual(6 * FRAME);
    });

    it('hears him over her though his voice dips between syllables (as it did with real audio)', () => {
      const { loop, pauseSpeaking } = talking('wait');
      herVoice(loop, 20);
      [0.18, 0.07, 0.01, 0.14, 0.14].forEach(amp => loop.frame(loud(amp), true, HER));
      expect(pauseSpeaking).toHaveBeenCalledTimes(1);
    });

    it('lets her carry on when what cut in was nothing, her own words, or "mm-hm" (#35)', async () => {
      for (const heard of ['', 'First the standup, then the review.', 'Mm-hm.', 'Yeah, okay']) {
        const { loop, deps, pauseSpeaking, resumeSpeaking } = talking(heard);
        herVoice(loop, 20);
        Array.from({ length: 6 }).forEach(() => loop.frame(loud(0.3), true, HER));
        expect(pauseSpeaking).toHaveBeenCalledTimes(1);
        feed(loop, Array(10).fill(0).map(quiet), false);
        await settle();
        expect(deps.send).not.toHaveBeenCalled();
        expect(deps.stopSpeaking).not.toHaveBeenCalled();
        expect(resumeSpeaking).toHaveBeenCalledTimes(1);
        expect(loop.current).toBe('speaking');
      }
    });

    it('keeps his short answer to her question when she had finished speaking', async () => {
      const made = setup('Tom');
      Object.assign(made.deps, { spokenRecently: () => ['Shall I email Sarah or Tom?'], now: () => 10_000 });
      made.loop.start();
      feed(made.loop, utterance());
      await settle();
      expect(made.deps.send).toHaveBeenCalledWith('Tom');
    });

    it('does not take the echo still in the room just after she stops for him', async () => {
      let now = 0;
      const { loop, deps } = talking('anything');
      Object.assign(deps, { now: () => now });
      herVoice(loop, 20);
      loop.speechEnded();
      expect(loop.current).toBe('listening');
      // 128 ms of her echo after the end: inside the tail, so it is held to her bar
      now += 128;
      loop.frame(echoFrame(), false, 0);
      now += 128;
      loop.frame(echoFrame(), false, 0);
      expect(loop.current).toBe('listening');
    });
  });

  it('waits longer for him to finish with "Let me think"', async () => {
    const { loop, deps } = setup();
    loop.start('patient');
    // A 1.3 s pause in the middle of what he says: not the end with "Let me think"
    feed(loop, [
      ...Array(4).fill(0).map(quiet),
      ...Array(8)
        .fill(0)
        .map(() => loud()),
      ...Array(10).fill(0).map(quiet),
    ]);
    await settle();
    expect(deps.transcribe).not.toHaveBeenCalled();
    feed(loop, Array(6).fill(0).map(quiet));
    await settle();
    expect(deps.transcribe).toHaveBeenCalledTimes(1);
  });
});

describe('knowing when he has finished (smart pauses)', () => {
  const speech = () => [
    ...Array(4).fill(0).map(quiet),
    ...Array(8)
      .fill(0)
      .map(() => loud()),
  ];
  const silence = (frames: number) => Array(frames).fill(0).map(quiet);

  function withModel(answer: (samples: Float32Array) => Promise<number | null>) {
    const made = setup();
    const endOfTurn = vi.fn(answer);
    const loop = new TalkLoop({ ...made.deps, endOfTurn });
    return { ...made, loop, endOfTurn };
  }

  it('answers after a short pause when the sentence sounds finished', async () => {
    const { loop, deps, endOfTurn } = withModel(async () => 0.9);
    loop.start();
    feed(loop, [...speech(), ...silence(4)]);
    await settle();
    expect(endOfTurn).toHaveBeenCalledTimes(1);
    expect(deps.transcribe).toHaveBeenCalledTimes(1);
  });

  it('waits longer when he stopped mid-thought', async () => {
    const { loop, deps } = withModel(async () => 0.1);
    loop.start();
    feed(loop, [...speech(), ...silence(4)]);
    await settle();
    // Past the usual one-second pause, still waiting for him
    feed(loop, silence(8));
    await settle();
    expect(deps.transcribe).not.toHaveBeenCalled();
    feed(loop, silence(9));
    await settle();
    expect(deps.transcribe).toHaveBeenCalledTimes(1);
  });

  it('ignores a late verdict once he has started talking again', async () => {
    let answer: (value: number) => void = () => undefined;
    const { loop, deps, endOfTurn } = withModel(() => new Promise(resolve => (answer = resolve)));
    loop.start();
    feed(loop, [...speech(), ...silence(4)]);
    expect(endOfTurn).toHaveBeenCalledTimes(1);
    feed(loop, [loud(), loud()]);
    answer(0.95);
    await settle();
    expect(deps.transcribe).not.toHaveBeenCalled();
  });

  it('falls back to the plain pause when the model cannot say', async () => {
    const { loop, deps } = withModel(async () => null);
    loop.start();
    feed(loop, [...speech(), ...silence(4)]);
    await settle();
    expect(deps.transcribe).not.toHaveBeenCalled();
    feed(loop, silence(5));
    await settle();
    expect(deps.transcribe).toHaveBeenCalledTimes(1);
  });
});

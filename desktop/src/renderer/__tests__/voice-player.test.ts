import { describe, expect, it, vi } from 'vitest';
import { AudioSpeaker } from '../voice/player';
import type { AudioOut, Clip } from '../voice/player';

const options = { rate: 1, lang: 'en-GB', voice: null };
const settle = () => new Promise(resolve => setTimeout(resolve, 0));

function setup(fail: (text: string) => boolean = () => false) {
  const played: string[] = [];
  let ended: (() => void) | null = null;
  const out: AudioOut = {
    decode: async bytes => ({ duration: 1, text: new TextDecoder().decode(bytes) }) as Clip,
    play: (clip, onEnded) => {
      played.push((clip as Clip & { text: string }).text);
      ended = onEnded;
    },
    stop: vi.fn(() => (ended = null)),
    pause: vi.fn(),
    resume: vi.fn(),
    level: () => 0.1,
  };
  const render = vi.fn(async (text: string) => {
    if (fail(text)) throw new Error('no voice');
    return new TextEncoder().encode(text);
  });
  const onFail = vi.fn();
  let now = 1000;
  const speaker = new AudioSpeaker(render, out, onFail, () => now);
  const end = async () => {
    const run = ended;
    ended = null;
    run?.();
    await settle();
  };
  return { speaker, out, render, onFail, played, end, tick: (ms: number) => (now += ms) };
}

describe('her voice played by the window', () => {
  it('plays each sentence in turn, rendering ahead, and goes idle at the end', async () => {
    const { speaker, render, played, end } = setup();
    speaker.speak('a1', 'One. Two. Three. Four.', options);
    await settle();
    expect(played).toEqual(['One.']);
    // The next two are already on their way
    expect(render).toHaveBeenCalledTimes(3);
    await end();
    await end();
    await end();
    expect(played).toEqual(['One.', 'Two.', 'Three.', 'Four.']);
    expect(speaker.current.status).toBe('speaking');
    await end();
    expect(speaker.current.status).toBe('idle');
    expect(speaker.level()).toBe(0);
  });

  it('asks for the engine voice it was given (Ava’s natural voice), not the system voice’s name', async () => {
    const { speaker, render } = setup();
    speaker.speak('a1', 'Hello.', { ...options, engineVoice: 'kokoro:af_heart' });
    await settle();
    expect(render).toHaveBeenCalledWith('Hello.', 'kokoro:af_heart', 'en-GB', 1);
  });

  it('a sentence that arrives while paused waits for resume; skip and stop drop what was coming', async () => {
    const { speaker, played, out } = setup();
    speaker.speak('a1', 'One. Two.', options);
    speaker.pause();
    await settle();
    expect(played).toEqual([]);
    expect(out.pause).toHaveBeenCalled();
    speaker.resume();
    expect(played).toEqual(['One.']);
    speaker.skip();
    await settle();
    expect(played).toEqual(['One.', 'Two.']);
    speaker.stop();
    expect(speaker.current.status).toBe('idle');
  });

  it('knows what she said lately, for the hands-free loop', async () => {
    const { speaker, end, tick } = setup();
    speaker.speak('a1', 'One. Two.', options);
    await settle();
    tick(40_000);
    await end();
    expect(speaker.spokenWithin(30_000)).toEqual(['Two.']);
    expect(speaker.spokenWithin(60_000)).toEqual(['One.', 'Two.']);
  });

  it('hands the rest of the line to the system voice when the Mac voice cannot render it', async () => {
    const { speaker, onFail, end } = setup(text => text === 'Two.');
    speaker.speak('a1', 'One. Two. Three.', options);
    await settle();
    await end();
    expect(onFail).toHaveBeenCalledWith('a1', 'Two. Three.');
    expect(speaker.current.status).toBe('idle');
  });

  it('skip while paused does not replay a sentence held for resume', async () => {
    const { speaker, played } = setup();
    speaker.speak('a1', 'One. Two. Three.', options);
    speaker.pause();
    await settle();
    speaker.skip();
    await settle();
    speaker.pause();
    speaker.resume();
    expect(played).toEqual(['Two.']);
  });

  it('a line that fails while paused (he is talking) goes to the system voice only on resume', async () => {
    const { speaker, onFail } = setup(text => text === 'One.');
    speaker.speak('a1', 'One. Two.', options);
    speaker.pause();
    await settle();
    expect(onFail).not.toHaveBeenCalled();
    speaker.resume();
    expect(onFail).toHaveBeenCalledWith('a1', 'One. Two.');
  });
});

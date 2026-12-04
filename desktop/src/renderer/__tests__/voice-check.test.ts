import { describe, expect, it, vi } from 'vitest';
import { CHECK_SENTENCE, checkVoice, wordMatch } from '../voice/check';
import type { CheckDeps } from '../voice/check';

function deps(overrides: Partial<CheckDeps> = {}): CheckDeps {
  let clock = 0;
  return {
    microphone: async () => ({ label: 'MacBook Air Microphone', echoCancellation: true }),
    speak: async () => {
      clock += 600;
      return { samples16k: new Float32Array(16_000 * 3), seconds: 3 };
    },
    listenInstalled: async () => true,
    transcribe: async () => {
      clock += 800;
      return 'Ava can hear you and answer you on this Mac.';
    },
    now: () => clock,
    ...overrides,
  };
}

describe('Check voice', () => {
  it('scores the words written down against the sentence, in order', () => {
    expect(wordMatch(CHECK_SENTENCE, 'ava can hear you and answer you on this mac')).toBe(1);
    expect(wordMatch(CHECK_SENTENCE, 'Ava can hear you')).toBeCloseTo(4 / 10);
    expect(wordMatch(CHECK_SENTENCE, '')).toBe(0);
  });

  it('all well: the microphone, her voice and writing down, each with what it found', async () => {
    const lines = await checkVoice(deps());
    expect(lines.map(line => line.ok)).toEqual([true, true, true]);
    expect(lines[0].text).toContain('MacBook Air Microphone');
    expect(lines[1].text).toContain('0.6 s for 3.0 s');
    expect(lines[2].text).toContain('100%');
  });

  it('says what to do when something is off, and goes on with the rest', async () => {
    const lines = await checkVoice(
      deps({
        microphone: async () => {
          throw Object.assign(new Error('denied'), { name: 'NotAllowedError' });
        },
        transcribe: async () => 'banana',
      }),
    );
    expect(lines[0]).toMatchObject({ ok: false });
    expect(lines[0].text).toContain('Privacy & Security');
    expect(lines[1].ok).toBe(true);
    expect(lines[2]).toMatchObject({ ok: false });
    expect(lines[2].text).toContain('banana');
  });

  it('asks for the speech model when it is not here, and never transcribes without it', async () => {
    let transcribed = false;
    const lines = await checkVoice(
      deps({
        listenInstalled: async () => false,
        transcribe: async () => {
          transcribed = true;
          return '';
        },
      }),
    );
    expect(lines[2].text).toContain('Download it');
    expect(transcribed).toBe(false);
  });

  it('a step that never answers fails with a line, it does not hang', async () => {
    vi.useFakeTimers();
    const pending = checkVoice(deps({ microphone: () => new Promise(() => undefined) }));
    await vi.advanceTimersByTimeAsync(20_000);
    const lines = await pending;
    vi.useRealTimers();
    expect(lines[0].text).toContain('did not answer');
    expect(lines).toHaveLength(3);
  });
});

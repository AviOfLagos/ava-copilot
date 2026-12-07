import { describe, expect, it } from 'vitest';
import { readAloudOf, readsAloud, speakable, speechChunks } from '../voice/speakable';
import { IDLE, Speaker, voiceFor, voicesFor } from '../voice/speaker';
import type { SpeakerState, Synth } from '../voice/speaker';

// A stand-in synthesizer: it keeps what it was asked to say, and the test says when each one ends
class FakeSynth implements Synth {
  said: { text: string; rate: number; lang: string; end: () => void; error: (reason?: string) => void }[] = [];
  paused = false;
  cancelled = 0;
  speak(utterance: SpeechSynthesisUtterance) {
    this.said.push({
      text: utterance.text,
      rate: utterance.rate,
      lang: utterance.lang,
      end: () => utterance.onend?.({} as SpeechSynthesisEvent),
      error: (reason?: string) => utterance.onerror?.({ error: reason } as SpeechSynthesisErrorEvent),
    });
  }
  cancel() {
    this.cancelled += 1;
  }
  pause() {
    this.paused = true;
  }
  resume() {
    this.paused = false;
  }
}
const utterance = (text: string) => ({ text }) as SpeechSynthesisUtterance;
const OPTIONS = { rate: 1.2, lang: 'en-GB', voice: null };
const voice = (name: string, lang: string, localService = true) =>
  ({ name, lang, localService, voiceURI: `uri:${name}` }) as SpeechSynthesisVoice;

describe('what Ava’s answer sounds like', () => {
  it('reads the words, not the marks, links or code', () => {
    expect(speakable('**Done.** See [the report](https://example.com/r) or https://example.com/x')).toBe(
      'Done. See the report or a link',
    );
    expect(speakable('Run this:\n```\nrm -rf x\n```\nThen `ls`.')).toBe('Run this: The code is in the chat. Then ls.');
    expect(speakable('## Plan\n- First step\n- Second step')).toBe('Plan First step. Second step.');
    expect(speakable('snake_case_name stays, *this* loses its marks')).toBe(
      'snake_case_name stays, this loses its marks',
    );
    expect(speechChunks('One. Two? Three!')).toEqual(['One.', 'Two?', 'Three!']);
    // A dot inside a number or a name does not end the sentence
    expect(speechChunks('Version 3.5 is out on example.com today. Try it.')).toEqual([
      'Version 3.5 is out on example.com today.',
      'Try it.',
    ]);
  });

  it('reads an answer aloud as it arrives only when he asked for that', () => {
    expect(readsAloud('always', false)).toBe(true);
    expect(readsAloud('voice', false)).toBe(false);
    expect(readsAloud('voice', true)).toBe(true);
    expect(readsAloud('off', true)).toBe(false);
    expect(readAloudOf('nonsense')).toBe('voice');
  });
});

describe('the speaker', () => {
  it('says one sentence after another, then stops', () => {
    const synth = new FakeSynth();
    const speaker = new Speaker(synth, utterance);
    const states: SpeakerState[] = [];
    speaker.subscribe(state => states.push(state));
    speaker.speak('r1', 'Hello there. How are you?', OPTIONS);
    expect(synth.said.map(item => item.text)).toEqual(['Hello there.']);
    expect(synth.said[0]).toMatchObject({ rate: 1.2, lang: 'en-GB' });
    expect(speaker.current).toMatchObject({ status: 'speaking', lineId: 'r1', index: 0, total: 2 });
    synth.said[0].end();
    expect(synth.said.map(item => item.text)).toEqual(['Hello there.', 'How are you?']);
    synth.said[1].end();
    expect(speaker.current).toEqual(IDLE);
    expect(states.at(-1)).toEqual(IDLE);
  });

  it('pauses, resumes, skips and stops, and a cancelled sentence ending late changes nothing', () => {
    const synth = new FakeSynth();
    const speaker = new Speaker(synth, utterance);
    speaker.speak('r1', 'One. Two. Three.', OPTIONS);
    speaker.pause();
    expect(synth.paused).toBe(true);
    expect(speaker.current.status).toBe('paused');
    speaker.resume();
    expect(speaker.current.status).toBe('speaking');

    speaker.skip();
    expect(speaker.current.index).toBe(1);
    // The skipped sentence reports its end after the cancel: it must not skip "Two." as well
    synth.said[0].end();
    expect(speaker.current.index).toBe(1);
    expect(synth.said.map(item => item.text)).toEqual(['One.', 'Two.']);

    speaker.pause();
    speaker.stop();
    // Stopping a paused voice resumes it first, or the next answer would start paused
    expect(synth.paused).toBe(false);
    expect(speaker.current).toEqual(IDLE);
    synth.said[1].end();
    expect(synth.said).toHaveLength(2);
  });

  it('moves on when a voice fails, and reads a new answer in place of the old', () => {
    const synth = new FakeSynth();
    const speaker = new Speaker(synth, utterance);
    speaker.speak('r1', 'One. Two.', OPTIONS);
    synth.said[0].error();
    expect(speaker.current.index).toBe(1);
    speaker.speak('r2', 'Fresh.', OPTIONS);
    expect(speaker.current).toMatchObject({ lineId: 'r2', index: 0, total: 1 });
    synth.said[1].end();
    expect(speaker.current.lineId).toBe('r2');
    speaker.speak('r3', '```\ncode only\n```', { ...OPTIONS, rate: 9 });
    expect(synth.said.at(-1)).toMatchObject({ text: 'The code is in the chat.', rate: 2 });
  });
});

describe('the speaker, when Chrome is in the way', () => {
  it('stops, not skips, when something else cancels her, and resumes before skipping a paused sentence', () => {
    const synth = new FakeSynth();
    const speaker = new Speaker(synth, utterance);
    speaker.speak('r1', 'One. Two. Three.', OPTIONS);
    synth.said[0].error('canceled');
    expect(speaker.current).toEqual(IDLE);
    expect(synth.said).toHaveLength(1);

    speaker.speak('r2', 'One. Two.', OPTIONS);
    speaker.pause();
    speaker.skip();
    expect(synth.paused).toBe(false);
    expect(speaker.current).toMatchObject({ status: 'speaking', index: 1 });
  });
});

describe('the Mac voice', () => {
  const voices = [
    voice('Daniel', 'en-GB'),
    voice('Samantha', 'en-US'),
    voice('Remote', 'en-GB', false),
    voice('Amélie', 'fr-CA'),
  ];

  it('keeps his choice while it exists, else the language’s own local voice', () => {
    expect(voiceFor(voices, 'uri:Samantha', 'en-GB')?.name).toBe('Samantha');
    expect(voiceFor(voices, 'uri:Gone', 'en-GB')?.name).toBe('Daniel');
    expect(voiceFor(voices, null, 'en-NG')?.name).toBe('Daniel');
    expect(voiceFor(voices, null, 'de-DE')).toBeNull();
  });

  it('never falls back to a joke voice, which comes first in the Mac’s list', () => {
    const mac = [voice('Albert', 'en-US'), voice('Bubbles', 'en-US'), voice('Samantha', 'en-US')];
    expect(voiceFor(mac, null, 'en-US')?.name).toBe('Samantha');
    expect(voiceFor([voice('Albert', 'en-US')], null, 'en-US')).toBeNull();
  });

  it('asks for Ava’s natural voice unless he chose a Mac voice', async () => {
    const { engineVoiceFor, NATURAL_DEFAULT } = await import('../voice/natural');
    expect(engineVoiceFor(null, null)).toBe(NATURAL_DEFAULT);
    expect(engineVoiceFor('kokoro:bm_george', null)).toBe('kokoro:bm_george');
    expect(engineVoiceFor('uri:Samantha', voice('Samantha', 'en-US'))).toBe('Samantha');
    // A Mac voice that is gone: the natural one, never a guess
    expect(engineVoiceFor('uri:Gone', voice('Samantha', 'en-US'))).toBe(NATURAL_DEFAULT);
  });

  it('offers local voices of his language, his own accent first', () => {
    expect(voicesFor(voices, 'en-US').map(item => item.name)).toEqual(['Samantha', 'Daniel']);
  });
});

describe('his recorded voice', () => {
  it('is mixed to one channel', async () => {
    const { mixDown } = await import('../voice/recorder');
    const one = new Float32Array([0.5, -0.5]);
    expect(mixDown([one])).toBe(one);
    expect(Array.from(mixDown([new Float32Array([1, 0, 1]), new Float32Array([0, 0])]))).toEqual([0.5, 0]);
  });
});

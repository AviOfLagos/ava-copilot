import { describe, expect, it } from 'vitest';
import { classifyIntent } from '../voice-intents';
import type { VoiceIntent } from '../voice-intents';

const PHRASES: Record<VoiceIntent, string[]> = {
  stop: [
    'stop',
    'Ava, stop',
    'give me a sec',
    'hold on',
    'hang on a second',
    'wait',
    'cut it out',
    'let me finish',
    'one moment please',
    'shut up',
    'stop talking',
    'Ava give me a moment',
    'Ava, that is enough',
  ],
  pause: ['pause', 'pause that', 'Ava, pause', 'pause for a moment', 'pause it please'],
  resume: [
    'resume',
    'carry on',
    'Ava, go on',
    "let's get back to that",
    'keep going',
    'where were we',
    'Ava, continue',
    'Ava, go ahead',
    'pick it back up',
  ],
  snooze: [
    'snooze',
    'snooze it',
    'push the reminder forward a bit',
    'remind me later',
    'Ava, remind me in ten minutes',
    'move it back a little',
    'ask me again later',
  ],
  skip: ['skip', 'skip that', 'Ava, next', 'skip ahead', 'move on', 'Ava, skip this one', 'never mind that one'],
  quiet: [
    'be quiet',
    'go quiet',
    'quiet',
    'Ava, quiet mode',
    "don't disturb me",
    'do not disturb',
    'mute yourself',
    'keep it down',
    'no more talking',
  ],
};

describe('commands understood by meaning (#46)', () => {
  for (const [intent, phrases] of Object.entries(PHRASES)) {
    it(`${intent}: ${phrases.length} phrasings`, () => {
      expect(phrases.length).toBeGreaterThanOrEqual(5);
      for (const phrase of phrases) {
        expect(classifyIntent(phrase), phrase).toMatchObject({ intent, sure: true });
      }
    });
  }

  it('reads how long to snooze', () => {
    expect(classifyIntent('Ava, remind me in ten minutes')?.minutes).toBe(10);
    expect(classifyIntent('snooze for 5 minutes')?.minutes).toBe(5);
    expect(classifyIntent('snooze it for an hour')?.minutes).toBe(60);
    expect(classifyIntent('snooze')?.minutes).toBeUndefined();
  });

  it('never takes ordinary speech for a command', () => {
    for (const talk of [
      'I need to stop at the shop on the way home',
      'we should wait for the report before we decide',
      'can you hold the meeting on Tuesday',
      'the next quarter looks good',
      'please remind me what we decided about the budget last week',
      'I will continue working on the deck tonight',
      'give me a sec to think about the pricing and then we can talk it through',
      'skip the intro and go straight to the numbers in the second slide',
      'it was quiet in the office this morning',
      'hold on to the receipt',
      'what is the next step',
      'enough',
      'go ahead',
      'continue',
      'next',
      'one at a time',
      'let me think',
      'give me a minute',
      'I paused the build yesterday',
      'okay',
      'yes',
    ]) {
      expect(classifyIntent(talk), talk).toBeNull();
    }
  });

  it('puts "stop talking for now" with quiet, not stop, and reads small numbers', () => {
    expect(classifyIntent('stop talking for now')).toMatchObject({ intent: 'quiet' });
    expect(classifyIntent('snooze for four minutes')?.minutes).toBe(4);
    expect(classifyIntent('snooze for 10')?.minutes).toBe(10);
  });

  it('is unsure, not sure, when addressed with a command word it cannot settle', () => {
    expect(classifyIntent('Ava hold the queue for me until I am back')).toEqual({ intent: 'stop', sure: false });
    expect(classifyIntent('Ava could you maybe snooze the thing')).toEqual({ intent: 'snooze', sure: false });
  });

  it('answers to the name she was given', () => {
    expect(classifyIntent('Nova, stop', ['Nova'])).toMatchObject({ intent: 'stop', sure: true });
    expect(classifyIntent('Nova hold the queue for me until I am back', ['Nova'])).toMatchObject({ sure: false });
  });
});

describe('listening sounds are not turns (#35)', () => {
  it('knows "mm-hm" and "yeah" from a real interruption', async () => {
    const { isBackchannel } = await import('../voice-intents');
    for (const sound of ['mm-hm', 'Mhm.', 'uh huh', 'Hmm', 'I see', 'got it']) {
      expect(isBackchannel(sound), sound).toBe(true);
    }
    for (const turn of [
      'yes',
      'yeah',
      'sure',
      'okay',
      'h',
      'oh',
      'yeah but wait',
      'okay move the review to Friday',
      'stop',
      'no',
      'what about Friday',
      '',
    ]) {
      expect(isBackchannel(turn), turn).toBe(false);
    }
  });
});

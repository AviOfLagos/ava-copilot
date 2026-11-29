import { beforeEach, describe, expect, it, vi } from 'vitest';
import type * as speakModule from '../speak';
import type { ReadOptions } from '../types';

/**
 * Reading aloud with its controls: pause, play, back and forward, and the rule that nothing is said over the
 * user's microphone.
 */

const fake = vi.hoisted(() => {
  const state = {
    stored: { threadId: null, messageId: null } as Record<string, unknown>,
    voiceRunning: false,
    voiceStarting: false,
    // Each read the engine was asked for; `end` is the voice finishing
    reads: [] as { sentences: string[]; from: number; options: ReadOptions; end: () => void }[],
    stops: 0,
  };
  return state;
});

vi.mock('@extension/storage', () => ({
  effectiveTtsEngine: () => 'system',
  stripTaskMarkers: (text: string) => text,
  personalityRateOf: () => undefined,
  personalityVoiceFor: () => undefined,
  threadStore: { get: async () => undefined },
  threadTts: (settings: unknown) => settings,
  ttsSettingsStore: { getSettings: async () => ({ engine: 'system', voice: '', rate: 1, readAloud: 'always' }) },
  ttsSpeakingStore: {
    get: async () => fake.stored,
    set: async (value: Record<string, unknown>) => void (fake.stored = value),
  },
  voiceHealthStore: { getHealth: async () => ({}) },
}));
vi.mock('../chromeEngine', () => ({
  read: (sentences: string[], from: number, options: ReadOptions) =>
    new Promise<void>(end => fake.reads.push({ sentences, from, options, end })),
  stop: async () => {
    fake.stops++;
    fake.reads.at(-1)?.end();
  },
  speaking: async () => false,
}));
vi.mock('../geminiEngine', () => ({ stop: async () => {}, speaking: async () => false }));
vi.mock('../../voice/engines/localTts', () => ({ stopLocalSpeech: async () => {}, localTtsEngine: () => ({}) }));
vi.mock('../../voice/engines/health', () => ({ slowVoice: () => null, noteSlowFallback: async () => {} }));
vi.mock('../../voice/engines/models', () => ({ installedVoiceModels: async () => null }));
vi.mock('../../personalities/voices', () => ({
  agentSpeaker: async () => null,
  personalityForThread: async () => null,
  spokenLine: (_: unknown, text: string) => text,
}));
vi.mock('../../registry/services', () => ({
  services: () => ({
    voice: {
      get running() {
        return fake.voiceRunning;
      },
      get starting() {
        return fake.voiceStarting;
      },
    },
  }),
}));

type Reader = typeof speakModule;
let reader: Reader;

// Three sentences, each long enough to be read on its own
const sentence = (word: string) => `${`${word} `.repeat(30).trim()}.`;
const ANSWER = [sentence('first'), sentence('second'), sentence('third')].join(' ');
const here = { threadId: 't1', messageId: 'm1' };

const reading = () => fake.stored.reading as { status: string; index: number; held: boolean } | undefined;
const started = (count: number) => vi.waitFor(() => expect(fake.reads).toHaveLength(count));

beforeEach(async () => {
  fake.stored = { threadId: null, messageId: null };
  fake.voiceRunning = false;
  fake.voiceStarting = false;
  fake.reads = [];
  fake.stops = 0;
  vi.resetModules();
  reader = await import('../speak');
});

describe('reading aloud', () => {
  it('reads sentence by sentence, says where it is, and puts itself away once heard', async () => {
    const done = reader.speak(ANSWER, here);
    await started(1);
    expect(fake.reads[0].sentences).toHaveLength(3);
    expect(reading()).toMatchObject({ status: 'playing', index: 0 });

    fake.reads[0].options.onSentence?.(2);
    await vi.waitFor(() => expect(reading()?.index).toBe(2));

    fake.reads[0].end();
    await done;
    expect(fake.stored).toEqual({ threadId: null, messageId: null });
  });

  it('pauses where it is and plays on from that sentence', async () => {
    void reader.speak(ANSWER, here);
    await started(1);
    fake.reads[0].options.onSentence?.(1);

    await reader.pauseSpeaking();
    expect(fake.reads[0].options.cancelled?.()).toBe(true);
    expect(reading()).toMatchObject({ status: 'paused', index: 1 });
    // A late word from the voice that was stopped changes nothing
    fake.reads[0].options.onSentence?.(2);
    expect(reading()).toMatchObject({ status: 'paused', index: 1 });

    void reader.resumeSpeaking();
    await started(2);
    expect(fake.reads[1].from).toBe(1);
    expect(reading()?.status).toBe('playing');
  });

  it('goes back and forward by sentences, and is over past the last', async () => {
    void reader.speak(ANSWER, here);
    await started(1);
    void reader.skipSpeaking(1);
    await started(2);
    expect(fake.reads[1].from).toBe(1);
    void reader.skipSpeaking(-1);
    await started(3);
    expect(fake.reads[2].from).toBe(0);

    // Paused, only the place moves
    await reader.pauseSpeaking();
    await reader.skipSpeaking(-1);
    expect(reading()).toMatchObject({ status: 'paused', index: 0 });
    await reader.skipSpeaking(1);
    await reader.skipSpeaking(1);
    expect(reading()).toMatchObject({ status: 'paused', index: 2 });
    expect(fake.reads).toHaveLength(3);
    await reader.skipSpeaking(1);
    expect(fake.stored).toEqual({ threadId: null, messageId: null });
  });

  it('falls silent when dictation takes the microphone, and plays only once asked after it is given back', async () => {
    void reader.speak(ANSWER, here);
    await started(1);
    const stops = fake.stops;

    await reader.holdSpeakingForMic(true);
    expect(fake.stops).toBe(stops + 1);
    expect(reading()).toMatchObject({ status: 'paused', held: true });
    await reader.resumeSpeaking();
    expect(fake.reads).toHaveLength(1);

    await reader.holdSpeakingForMic(false);
    expect(reading()).toMatchObject({ status: 'paused', held: false });
    expect(fake.reads).toHaveLength(1);
    void reader.resumeSpeaking();
    await started(2);
  });

  it('keeps an answer that arrives during dictation waiting, and drops a notice', async () => {
    await reader.holdSpeakingForMic(true);
    await reader.speak(ANSWER, here, {}, 'answer');
    expect(reading()).toMatchObject({ status: 'paused', held: true, index: 0 });
    await reader.speak('A new message from Ada.', { threadId: 'inbox', messageId: 'n' }, {}, 'notice');
    expect(fake.stored.threadId).toBe('t1');
    expect(fake.reads).toHaveLength(0);
  });

  it('lets only what the user asked for, or the same chat, take a paused reading place', async () => {
    void reader.speak(ANSWER, here);
    await started(1);
    await reader.pauseSpeaking();

    await reader.speak('A notice.', { threadId: 'inbox', messageId: 'n' }, {}, 'notice');
    await reader.speak('Another chat.', { threadId: 't2', messageId: 'm2' }, {}, 'answer');
    expect(fake.stored.messageId).toBe('m1');

    void reader.speak('The same chat again.', { threadId: 't1', messageId: 'm3' }, {}, 'answer');
    await started(2);
    expect(fake.stored.messageId).toBe('m3');
  });

  it('does not play over a voice conversation, and stopping leaves the conversation voice alone', async () => {
    void reader.speak(ANSWER, here);
    await started(1);
    await reader.pauseSpeaking();
    fake.voiceRunning = true;
    await reader.resumeSpeaking();
    expect(fake.reads).toHaveLength(1);
    const stops = fake.stops;
    await reader.stopSpeaking();
    expect(fake.stops).toBe(stops);
    expect(fake.stored).toEqual({ threadId: null, messageId: null });
  });

  it('stays quiet from the moment a voice conversation starts to open', async () => {
    void reader.speak(ANSWER, here);
    await started(1);
    await reader.pauseSpeaking();
    fake.voiceStarting = true;
    await reader.resumeSpeaking();
    await reader.speak('An answer meanwhile.', { threadId: 't1', messageId: 'm9' }, {}, 'answer');
    expect(fake.reads).toHaveLength(1);
    expect(fake.stored.messageId).toBe('m1');
  });

  it('never says a reading stopped while it was still getting ready', async () => {
    const done = reader.speak(ANSWER, here);
    await reader.stopSpeaking();
    await done;
    expect(fake.reads).toHaveLength(0);
    expect(fake.stored).toEqual({ threadId: null, messageId: null });
  });

  it('starts paused when a pause lands while it is still getting ready', async () => {
    const done = reader.speak(ANSWER, here);
    await reader.pauseSpeaking();
    await done;
    expect(reading()?.status).toBe('paused');
    expect(fake.reads).toHaveLength(0);
  });

  it('keeps a paused reading through a restart of the background', async () => {
    void reader.speak(ANSWER, here);
    await started(1);
    await reader.pauseSpeaking();
    vi.resetModules();
    const again = await import('../speak');
    await again.recoverSpeaking();
    expect(reading()?.status).toBe('paused');
    void again.resumeSpeaking();
    await started(2);
  });
});

import {
  effectiveTtsEngine,
  personalityRateOf,
  personalityVoiceFor,
  threadStore,
  threadTts,
  ttsSettingsStore,
  ttsSpeakingStore,
  voiceHealthStore,
} from '@extension/storage';
import type { Reading, TtsEngineId } from '@extension/storage';
import { agentSpeaker, personalityForThread, spokenLine } from '../personalities/voices';
import type { Speaker } from '../personalities/voices';
import { services } from '../registry/services';
import * as chromeEngine from './chromeEngine';
import * as geminiEngine from './geminiEngine';
import { missingVoiceFiles } from './missing';
import { toSpeakableText } from './markdown';
import { chunkText } from './chunk';
import type { ReadOptions, SpeakOptions, TtsEngine } from './types';
import { noteSlowFallback, slowVoice } from '../voice/engines/health';
import { localTtsEngine, stopLocalSpeech } from '../voice/engines/localTts';
import { installedVoiceModels } from '../voice/engines/models';

function engineFor(id: string): TtsEngine {
  if (id === 'kitten' || id === 'kokoro') return localTtsEngine(id);
  return id === 'gemini' ? geminiEngine : chromeEngine;
}

/**
 * Who asked for the words: the user (the speaker button), a task that just answered (read-aloud), or a notice the
 * user did not ask for (an Inbox announcement). Only what the user asked for may break into a paused reading.
 */
export type SpeakKind = 'asked' | 'answer' | 'notice';

type Current = Reading & { threadId: string; messageId: string };

// The reading now playing or paused. The store mirrors it, for the panels and for after the background slept
let current: Current | null = null;
let restored = false;
// Bumped whenever what is playing is paused, moved or replaced: a run that was overtaken changes nothing
let run = 0;
// Bumped by every new reading and every stop: one still getting ready when overtaken is never said
let request = 0;
// Dictation has the microphone: nothing is read meanwhile
let micHeld = false;
// Bumped by every pause: a reading asked for before one, and still getting ready, starts paused
let pauses = 0;
// The engine of the reading being said: a chat can speak with another engine than Settings
let speakingEngine: TtsEngineId | null = null;

/** The reading now playing or paused, including one kept from before the background restarted. */
async function reading(): Promise<Current | null> {
  if (restored) return current;
  const stored = await ttsSpeakingStore.get();
  // Something newer began while the store was read
  if (restored) return current;
  restored = true;
  if (stored?.reading && stored.threadId && stored.messageId) {
    current = { ...stored.reading, held: micHeld, threadId: stored.threadId, messageId: stored.messageId };
  }
  return current;
}

async function publish(): Promise<void> {
  restored = true;
  if (!current) return ttsSpeakingStore.set({ threadId: null, messageId: null });
  const { threadId, messageId, ...rest } = current;
  await ttsSpeakingStore.set({ threadId, messageId, reading: { ...rest } });
}

/** A voice conversation is on, or being started: nothing is read over it. */
const inConversation = (): boolean => services().voice.running || services().voice.starting;

async function stopEngines(): Promise<void> {
  await Promise.allSettled([chromeEngine.stop(), geminiEngine.stop(), stopLocalSpeech()]);
}

/** Stops reading and puts the reading away. Safe to call when nothing is being read. */
export async function stopSpeaking(): Promise<void> {
  const wasPlaying = current?.status === 'playing';
  request++;
  run++;
  current = null;
  await publish();
  // A voice conversation speaks through the same engines: closing a paused reading must not cut it off
  if (wasPlaying || !inConversation()) await stopEngines();
}

/** Falls silent at once and keeps the place, for `resumeSpeaking`. */
export async function pauseSpeaking(): Promise<void> {
  pauses++;
  if ((await reading())?.status !== 'playing' || !current) return;
  run++;
  current.status = 'paused';
  await Promise.all([publish(), stopEngines()]);
}

/** Goes on from the start of the sentence it was paused in. Never over dictation or a voice conversation. */
export async function resumeSpeaking(): Promise<void> {
  if ((await reading())?.status !== 'paused' || !current || micHeld || inConversation()) return;
  await play(current.index);
}

/** Back or forward by sentences. Past the last one the reading is over; paused, it only moves its place. */
export async function skipSpeaking(delta: number): Promise<void> {
  if (!(await reading()) || !current) return;
  const index = Math.max(0, current.index + delta);
  if (index >= current.sentences.length) return stopSpeaking();
  current.index = index;
  if (current.status === 'paused') return publish();
  const mine = ++run;
  await Promise.all([publish(), stopEngines()]);
  if (mine === run) await play(index);
}

/** The microphone went to dictation, or came back: reading pauses, and waits for the user's Play. */
export async function holdSpeakingForMic(on: boolean): Promise<void> {
  micHeld = on;
  if (on) await pauseSpeaking();
  if (!(await reading()) || !current || current.held === micHeld) return;
  current.held = micHeld;
  await publish();
}

/**
 * After the background restarted: a paused reading stays, ready to go on. One that was playing can no longer be
 * followed (its events went to the worker that is gone), so it is put away once the voice has finished.
 */
export async function recoverSpeaking(): Promise<void> {
  const kept = await reading();
  if (kept?.status !== 'playing' || run !== 0) return;
  // Asked of the engine that is reading it, which a chat or a fallback may have set apart from Settings
  if (
    await engineFor(kept.engine)
      .speaking()
      .catch(() => false)
  ) {
    setTimeout(() => void recoverSpeaking(), 2000);
    return;
  }
  if (run !== 0) return;
  current = null;
  await publish();
}

/** Whether the chosen engine is speaking right now. */
export async function speaking(): Promise<boolean> {
  if (speakingEngine) return engineFor(speakingEngine).speaking();
  const settings = await ttsSettingsStore.getSettings();
  const installed = await installedVoiceModels().catch(() => null);
  return engineFor(effectiveTtsEngine(settings, installed)).speaking();
}

/** Says the current reading from sentence `from`; resolves once it was heard, paused, moved or stopped. */
async function play(from: number): Promise<void> {
  const playing = current;
  if (!playing) return;
  const mine = ++run;
  playing.index = from;
  // The microphone or a conversation took the floor meanwhile: it waits for Play
  if (micHeld || inConversation()) {
    playing.status = 'paused';
    return publish();
  }
  playing.status = 'playing';
  await publish();
  if (mine !== run) return;
  const options: ReadOptions = {
    voice: playing.voice,
    rate: playing.rate,
    cancelled: () => mine !== run,
    onSentence: index => {
      if (mine !== run || index === playing.index) return;
      playing.index = index;
      void publish();
    },
  };
  speakingEngine = playing.engine;
  try {
    try {
      await engineFor(playing.engine).read(playing.sentences, from, options);
    } catch (error) {
      // An on-device voice whose files are not downloaded (or failed to load): the answer is still said, with the
      // computer's own voice, and Settings › Voice offers the download
      const local = playing.engine === 'kitten' || playing.engine === 'kokoro';
      if (!local || !missingVoiceFiles(error) || mine !== run) throw error;
      playing.engine = 'system';
      playing.voice = playing.fallbackVoice;
      speakingEngine = 'system';
      await chromeEngine.read(playing.sentences, playing.index, { ...options, voice: playing.voice });
    }
  } finally {
    if (mine === run) {
      speakingEngine = null;
      current = null;
      await publish();
    }
  }
}

/**
 * Reads an answer aloud: markdown becomes words, whatever was being read is replaced (one speaker at a time), and
 * the chosen engine takes it from there. While dictation has the microphone it waits, paused. Never speaks while a
 * voice conversation is going - it announces things itself, and two voices at once would only confuse things.
 */
export async function speak(
  text: string,
  // `speaker`: someone other than the chat's own voice says it (an agent's line), its name first
  context: { threadId: string; messageId: string; speaker?: Speaker | null },
  options: SpeakOptions = {},
  kind: SpeakKind = 'asked',
): Promise<void> {
  if (inConversation()) return;
  if (kind !== 'asked') {
    const waiting = await reading();
    // A notice never talks over the microphone, nor takes a paused reading's place (it is in the Inbox)
    if (kind === 'notice' && (micHeld || waiting?.status === 'paused')) return;
    // Nor does another chat's answer: it has its own speaker button
    if (kind === 'answer' && waiting?.status === 'paused' && waiting.threadId !== context.threadId) return;
  }
  const mine = ++request;
  const quiet = pauses;
  const stored = await ttsSettingsStore.getSettings();
  const thread = await threadStore.get(context.threadId).catch(() => undefined);
  const chosen = threadTts(stored, thread?.voice);
  // Until the user picks, a voice on this computer speaks when one is installed (effectiveTtsEngine)
  const installed = await installedVoiceModels().catch(() => null);
  // A voice name from Settings belongs to the engine of Settings
  const settings = {
    ...chosen,
    engine: effectiveTtsEngine(chosen, installed),
    voice: chosen.engine === stored.engine ? stored.voice : '',
  };
  const said = toSpeakableText(text);
  if (mine !== request) return;
  run++;
  current = null;
  speakingEngine = null;
  await Promise.all([publish(), stopEngines()]);
  if (!said) return;

  // A voice on this computer that makes speech slower than it plays leaves a pause after every sentence: the computer's
  // own voice speaks instead, and the Inbox says so (voice/engines/health.ts)
  const slow = slowVoice(settings.engine, await voiceHealthStore.getHealth(), said.length);
  if (slow) {
    settings.engine = 'system';
    settings.voice = '';
    void noteSlowFallback(slow);
  }

  // The chat's personality (an agent's chat: the agent's) may ask for its own voice and pace
  const personality = await personalityForThread(thread).catch(() => null);
  const speaker = context.speaker ?? (await agentSpeaker(thread?.agentId).catch(() => null));
  const spoken = context.speaker ? spokenLine(context.speaker, said) : said;
  const voiceFor = (engine: string): string | undefined =>
    options.voice ??
    personalityVoiceFor(engine, speaker ?? personality) ??
    (engine === settings.engine ? settings.voice || undefined : undefined);
  if (mine !== request) return;
  const sentences = chunkText(spoken);
  if (!sentences.length) return;
  current = {
    threadId: context.threadId,
    messageId: context.messageId,
    status: 'paused',
    sentences,
    index: 0,
    held: micHeld,
    engine: settings.engine,
    voice: voiceFor(settings.engine),
    fallbackVoice: voiceFor('system'),
    rate: options.rate ?? speaker?.rate ?? personalityRateOf(personality) ?? settings.rate,
  };
  // Dictation, a pause or a conversation that began while it was getting ready: it waits for Play
  if (micHeld || pauses !== quiet || inConversation()) return publish();
  await play(0);
}

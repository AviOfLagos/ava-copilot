import { KITTEN_VOICES, KOKORO_VOICES, localVoice, voiceEngineSettingsStore } from '@extension/storage';
import type { LocalTtsEngineId } from '@extension/storage';
import { AppError } from '@extension/shared';
import { followTrack } from '../../tts/progress';
import { sentenceAt } from '../../tts/position';
import type { ReadOptions, SpeakOptions, TtsEngine } from '../../tts/types';
import { askVoiceOffscreen, toVoiceOffscreen } from './offscreen';

/**
 * The local voices behind WS2's TTS interface: KittenTTS and Kokoro speak in the offscreen document (a worker makes
 * the audio, the document plays it), nothing leaves the computer. `speak()` resolves once the answer has been
 * heard, the same contract as the system voices.
 */

type SpeakReply = { ok?: boolean; error?: string; ms?: number; stats?: Record<string, unknown> };

let speakingNow = false;

function isVoiceOf(engine: LocalTtsEngineId, voice: string | undefined): voice is string {
  const voices: readonly string[] = engine === 'kokoro' ? KOKORO_VOICES : KITTEN_VOICES;
  return !!voice && voices.includes(voice);
}

/** Speaks with a local engine and returns the offscreen document's timings. */
export async function speakLocally(
  engine: LocalTtsEngineId,
  text: string,
  options: SpeakOptions = {},
  // Names the reading, for the offscreen document to report how far it got
  track?: string,
): Promise<SpeakReply> {
  // The voice chosen for this engine; a system voice name from Settings › Voice output means nothing here
  const voice = isVoiceOf(engine, options.voice)
    ? options.voice
    : localVoice(engine, await voiceEngineSettingsStore.getSettings());
  if (options.cancelled?.()) return { ok: true };
  speakingNow = true;
  try {
    const reply = await toVoiceOffscreen<SpeakReply>(
      {
        type: 'local_tts_speak',
        engine,
        text,
        voice,
        rate: options.rate ?? 1,
        ...(track ? { track } : {}),
      },
      options.cancelled,
    );
    if (!reply?.ok) throw new AppError('unavailable', reply?.error || 'The local voice could not speak.');
    return reply;
  } finally {
    speakingNow = false;
  }
}

export function localTtsEngine(engine: LocalTtsEngineId): TtsEngine {
  return {
    read: (sentences, from, options) => readLocally(engine, sentences, from, options),
    stop: stopLocalSpeech,
    speaking: localSpeaking,
  };
}

/** Reads from sentence `from`: the voice gets the rest of the words, and reports how far into them it is. */
async function readLocally(
  engine: LocalTtsEngineId,
  sentences: string[],
  from: number,
  options: ReadOptions = {},
): Promise<void> {
  const rest = sentences.slice(from);
  const { track, done } = followTrack(share => options.onSentence?.(from + sentenceAt(rest, share)));
  try {
    await speakLocally(engine, rest.join('\n'), options, track);
  } finally {
    done();
  }
}

export async function stopLocalSpeech(): Promise<void> {
  await askVoiceOffscreen({ type: 'local_tts_stop' });
}

export async function localSpeaking(): Promise<boolean> {
  if (speakingNow) return true;
  return (await askVoiceOffscreen<{ running?: boolean }>({ type: 'local_tts_running' }))?.running ?? false;
}

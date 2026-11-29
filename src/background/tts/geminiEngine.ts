import { t } from '@extension/i18n';
import { llmProviderStore, ProviderTypeEnum } from '@extension/storage';
import { AppError } from '@extension/shared';
import { ensureOffscreen, toOffscreen } from '../offscreen';
import { synthesizeSpeech } from './gemini';
import { pcmToWavDataUrl } from './wav';
import { followTrack } from './progress';
import { sentenceAt, shareBefore } from './position';
import type { ReadOptions, SpeakOptions } from './types';

let pending: { resolve: () => void; reject: (error: unknown) => void } | null = null;

async function geminiApiKey(): Promise<string | null> {
  const providers = await llmProviderStore.getAllProviders();
  const match = Object.values(providers).find(provider => provider.type === ProviderTypeEnum.Gemini && provider.apiKey);
  return match?.apiKey ?? null;
}

// The last clip made, so going back, forward or on again after a pause costs no second request
let made: { key: string; dataUrl: string } | null = null;

async function clipFor(text: string, voice: string | undefined): Promise<string> {
  const key = JSON.stringify([voice ?? '', text]);
  if (made?.key === key) return made.dataUrl;
  const apiKey = await geminiApiKey();
  if (!apiKey) {
    throw new AppError('invalid', t('speak_errors_noKey'));
  }
  const { base64, sampleRateHz } = await synthesizeSpeech(apiKey, text, { voice: voice || undefined });
  made = { key, dataUrl: pcmToWavDataUrl(base64, sampleRateHz) };
  return made.dataUrl;
}

/** Plays a clip from `from` (a share of it) and resolves once playback ends, or is stopped. */
async function play(audio: string, options: SpeakOptions, from = 0, track?: string): Promise<void> {
  await ensureOffscreen();
  if (options.cancelled?.()) return;
  pending?.resolve();
  // Waited for from before the clip is sent: a stop that arrives while it is on its way still settles it
  const ended = new Promise<void>((resolve, reject) => {
    pending = { resolve, reject };
  });
  await toOffscreen({ type: 'tts_play', audio, from, track });
  await ended;
}

/**
 * Engine B, optional: the background fetches audio with the Gemini key (never sent anywhere else),
 * then hands only the resulting bytes to the offscreen document to play. `speak()` resolves only once
 * playback actually ends, the same contract the system-voice engine has, so the caller never has to
 * know which engine is in use.
 */
export async function speak(text: string, options: SpeakOptions = {}): Promise<void> {
  await play(await clipFor(text, options.voice), options);
}

/** The whole answer is made as one clip; a sentence is a place in it, found by how many letters come before. */
export async function read(sentences: string[], from: number, options: ReadOptions = {}): Promise<void> {
  const audio = await clipFor(sentences.join('\n'), options.voice);
  if (options.cancelled?.()) return;
  const { track, done } = followTrack(share => options.onSentence?.(sentenceAt(sentences, share)));
  try {
    await play(audio, options, shareBefore(sentences, from), track);
  } finally {
    done();
  }
}

export async function stop(): Promise<void> {
  await toOffscreen({ type: 'tts_stop' }).catch(() => {});
  pending?.resolve();
  pending = null;
}

export async function speaking(): Promise<boolean> {
  const result = await toOffscreen<{ running?: boolean }>({ type: 'tts_running' }).catch(() => ({ running: false }));
  return result.running ?? false;
}

/** The offscreen player finished the clip on its own; called from the runtime message listener. */
export function onEnded(): void {
  pending?.resolve();
  pending = null;
}

/** The offscreen player could not play the clip; called from the runtime message listener. */
export function onError(message: string): void {
  pending?.reject(new AppError('unknown', message));
  pending = null;
}

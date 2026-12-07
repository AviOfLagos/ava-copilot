import { DEFAULT_KOKORO_VOICE, KOKORO_VOICES } from '@protocol';
import type { KokoroVoice } from '@protocol';

/**
 * Ava's natural voice (docs/desktop-voice.md, V4): Kokoro, made by Ava Brain on this Mac. It is the default; until it
 * is downloaded the main process reads with the best Mac voice instead, so nothing he hears waits on the download.
 */

export const KOKORO_PREFIX = 'kokoro:';
export const NATURAL_DEFAULT = `${KOKORO_PREFIX}${DEFAULT_KOKORO_VOICE}`;

export const KOKORO_NAMES: Record<KokoroVoice, string> = {
  af_heart: 'Heart · American, warm',
  am_michael: 'Michael · American',
  bf_emma: 'Emma · British',
  bm_george: 'George · British',
};

export const naturalChoices = KOKORO_VOICES.map(voice => ({
  value: `${KOKORO_PREFIX}${voice}`,
  label: KOKORO_NAMES[voice],
}));

export const isNatural = (chosen: string | null): boolean => !!chosen?.startsWith(KOKORO_PREFIX);

/**
 * The voice the player asks the main process for: the natural voice he chose (or the default one when he chose
 * none), else the Mac voice he chose by name.
 */
export function engineVoiceFor(chosen: string | null, macVoice: SpeechSynthesisVoice | null): string {
  if (chosen && isNatural(chosen)) return chosen;
  if (chosen && macVoice && macVoice.voiceURI === chosen) return macVoice.name;
  return NATURAL_DEFAULT;
}

import { KOKORO_VOICES } from '@protocol';
import type { KokoroVoice } from '@protocol';

/**
 * Which engine reads a sentence aloud (docs/desktop-voice.md, V4). The window names the voice it wants: a Kokoro voice
 * as `kokoro:<voice>` (Ava's natural voice, made by Ava Brain on this Mac), anything else a Mac voice for `say`.
 */
export const KOKORO_PREFIX = 'kokoro:';

export type SpeakEngine = { engine: 'kokoro'; voice: KokoroVoice } | { engine: 'mac'; voice: string | null };

export function speakEngine(voice: string | null): SpeakEngine {
  if (voice?.startsWith(KOKORO_PREFIX)) {
    const name = voice.slice(KOKORO_PREFIX.length);
    const known = KOKORO_VOICES.find(item => item === name);
    // A Kokoro voice the app does not carry reads in the default one, never as a Mac voice of that name
    return { engine: 'kokoro', voice: known ?? 'af_heart' };
  }
  return { engine: 'mac', voice };
}

import { classifyIntent } from '@voice-intents';
import type { VoiceIntent } from '@voice-intents';
import type { FloorMode } from './floor';

/** What a spoken command can do to Ava's voice (the chat's voice, `VoiceOut`, satisfies this). */
export interface VoiceControls {
  stop: () => void;
  pause: () => boolean;
  carryOn: () => void;
  skip: () => void;
  setMode: (mode: FloorMode) => void;
}

/**
 * A command spoken to Ava (#46): understood by meaning on this Mac, no model. Returns whether it was one and was done.
 * Snooze needs her tools, and a guess the patterns were unsure of may be a real message, so both go on to the chat.
 */
export function runSpokenCommand(
  words: string,
  controls: VoiceControls,
  where: { speaking: boolean; held: boolean },
  nameWords?: string[],
): VoiceIntent | null {
  const match = classifyIntent(words, nameWords);
  if (!match?.sure) return null;
  // While she is silent and nothing is held, "go ahead" or "stop" is an answer to her, so it goes to the chat. Only
  // quiet is always a command
  if (match.intent !== 'quiet' && !where.speaking && !where.held) return null;
  if (match.intent === 'resume' && !where.held) return null;
  if (match.intent === 'skip' && !where.speaking) return null;
  switch (match.intent) {
    case 'stop':
      controls.stop();
      return 'stop';
    case 'pause':
      controls.pause();
      return 'pause';
    case 'resume':
      controls.carryOn();
      return 'resume';
    case 'skip':
      controls.skip();
      return 'skip';
    case 'quiet':
      controls.setMode('quiet');
      return 'quiet';
    default:
      return null;
  }
}

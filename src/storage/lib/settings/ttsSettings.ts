import { StorageEnum } from '../base/enums';
import { createStorage } from '../base/base';
import type { BaseStorage } from '../base/types';
import type { InstalledVoiceModels } from './voiceEngineSettings';

// When answers are read aloud without being asked: never, only after the user spoke, or always
export type ReadAloudMode = 'off' | 'voice' | 'always';

// Which engine speaks: the operating system's voices (free, offline, the default) or Gemini's cloud voices
export type TtsEngineId = 'system' | 'gemini' | 'kitten' | 'kokoro';

export interface TtsSettingsConfig {
  readAloud: ReadAloudMode;
  engine: TtsEngineId;
  // The user picked the engine; until then a voice conversation speaks with KittenTTS when it is installed
  engineChosen: boolean;
  // A voice name from the chosen engine; '' uses its default
  voice: string;
  // Speaking rate; 1 is normal speed
  rate: number;
  // The last answer read aloud on its own, so a run that settles twice never speaks it twice
  lastSpokenMessageId: string | null;
}

export const DEFAULT_TTS_SETTINGS: TtsSettingsConfig = {
  readAloud: 'voice',
  engine: 'system',
  engineChosen: false,
  voice: '',
  rate: 1,
  lastSpokenMessageId: null,
};

/**
 * Which engine reads answers aloud. The user's pick, once they made one; until then a voice on this computer when one
 * is installed (KittenTTS, then Kokoro), because the system voices are the roughest; the system voices only when
 * neither is there.
 */
export function effectiveTtsEngine(
  settings: Pick<TtsSettingsConfig, 'engine' | 'engineChosen'>,
  installed: InstalledVoiceModels | null,
): TtsEngineId {
  if (settings.engineChosen) return settings.engine;
  if (installed?.kitten) return 'kitten';
  if (installed?.kokoro) return 'kokoro';
  return settings.engine;
}

export type TtsSettingsStorage = BaseStorage<TtsSettingsConfig> & {
  getSettings: () => Promise<TtsSettingsConfig>;
  updateSettings: (changes: Partial<TtsSettingsConfig>) => Promise<void>;
};

const storage = createStorage<TtsSettingsConfig>('tts-settings', DEFAULT_TTS_SETTINGS, {
  storageEnum: StorageEnum.Local,
  liveUpdate: true,
});

export const ttsSettingsStore: TtsSettingsStorage = {
  ...storage,
  async getSettings() {
    return { ...DEFAULT_TTS_SETTINGS, ...(await storage.get()) };
  },
  async updateSettings(changes) {
    await storage.set({ ...(await ttsSettingsStore.getSettings()), ...changes });
  },
};

// What is being read aloud, if anything. The background sets this the instant it starts, pauses or
// stops, so every open panel shows the same controls without asking. Session storage: a paused
// reading survives the background going to sleep, and nothing outlives the browser.
export interface TtsSpeakingState {
  threadId: string | null;
  messageId: string | null;
  // The answer being read, while it plays or waits paused; absent when nothing is being read
  reading?: Reading;
}

/** One reading aloud, sentence by sentence, so it can be paused, moved back and forth, and picked up again. */
export interface Reading {
  status: 'playing' | 'paused';
  sentences: string[];
  // The sentence being read, or the one it goes on from
  index: number;
  // The microphone is the user's now (dictation): it cannot play until that ends
  held: boolean;
  engine: TtsEngineId;
  voice?: string;
  // The computer's own voice to go on with, should an on-device voice turn out to be missing
  fallbackVoice?: string;
  rate: number;
}

export const EMPTY_SPEAKING: TtsSpeakingState = { threadId: null, messageId: null };

let speaking: BaseStorage<TtsSpeakingState> | null = null;

/**
 * What is being read aloud right now, in session storage (it must not outlive the browser). Made on
 * first use, not on import: pages and tests that only read settings never touch session storage.
 */
function speakingStore(): BaseStorage<TtsSpeakingState> {
  speaking ??= createStorage<TtsSpeakingState>('tts-speaking', EMPTY_SPEAKING, {
    storageEnum: StorageEnum.Session,
    liveUpdate: true,
  });
  return speaking;
}

export const ttsSpeakingStore: BaseStorage<TtsSpeakingState> = {
  get: () => speakingStore().get(),
  set: value => speakingStore().set(value),
  getSnapshot: () => speakingStore().getSnapshot(),
  subscribe: listener => speakingStore().subscribe(listener),
};

import { StorageEnum } from '../base/enums';
import { createStorage } from '../base/base';
import type { BaseStorage } from '../base/types';
import { ttsSettingsStore } from './ttsSettings';
import type { TtsSettingsConfig } from './ttsSettings';

/**
 * Settings › Voice engines: which engines hear and speak, and whether a conversation runs on Gemini Live (audio
 * to the cloud) or in economy mode (speech recognised on the device, a text model answers, a local voice speaks).
 * The model files are downloaded on first use (`@extension/shared` voice-models), or packed into a dev build by
 * `node scripts/voice-models-setup.mjs`.
 */

// Live: Gemini hears, thinks and speaks. Economy: audio never leaves the device; only text goes to a model.
// Auto (the default): Gemini Live when there is a Gemini key, because it hears accents far better than the small
// models on the device; economy without one, so talking needs no key (see resolveVoiceMode)
export type VoiceMode = 'auto' | 'live' | 'economy';

// Who turns speech into text. Gemini only in a Live conversation; the others run on the device
export type SttEngineId = 'gemini' | 'moonshine' | 'whisper' | 'vosk';
export type LocalSttEngineId = Exclude<SttEngineId, 'gemini'>;

// Who speaks. `system` and `gemini` are WS2's engines; `kitten` and `kokoro` run on the device
export type VoiceTtsEngineId = 'system' | 'kitten' | 'kokoro' | 'gemini';
export type LocalTtsEngineId = 'kitten' | 'kokoro';

export type MoonshineSize = 'tiny' | 'base';

// The text model an economy conversation uses: the model the chats use (the default, so voice is as able as chat),
// the quick model, or a model running on this Mac
export type EconomyModelRole = 'chat' | 'fast' | 'local';
// Who answers when that model refuses the voice tools (#183): another of those models, or nobody (Ava says why).
// Nobody unless he chooses one, so a turn never goes to a cloud model he did not pick
export type EconomyToolsFallback = EconomyModelRole | 'none';

export interface VoiceEngineSettings {
  mode: VoiceMode;
  // The user picked the mode in Settings › Voice engines (an older stored "live" may just be the old default)
  modeChosen: boolean;
  stt: SttEngineId;
  // The user picked who hears (Whisper otherwise takes over from the default Moonshine when installed)
  sttChosen: boolean;
  moonshineSize: MoonshineSize;
  // Recognise speech on the graphics card (WebGPU) when its weights are installed; else on the processor
  sttGpu: boolean;
  kittenVoice: string;
  kokoroVoice: string;
  economyModel: EconomyModelRole;
  // The user picked the text model in Settings › Voice engines (an older stored "fast" may just be the old default)
  economyModelChosen: boolean;
  economyToolsFallback: EconomyToolsFallback;
  // A conversation with nothing said and no task running for this long ends by itself; 0 never
  idleEndMinutes: number;
}

export const KITTEN_VOICES = ['Bella', 'Jasper', 'Luna', 'Bruno', 'Rosie', 'Hugo', 'Kiki', 'Leo'] as const;
export const KOKORO_VOICES = [
  'af_heart',
  'af_bella',
  'af_nicole',
  'af_sarah',
  'am_michael',
  'am_fenrir',
  'bf_emma',
  'bm_george',
] as const;

export const DEFAULT_VOICE_ENGINE_SETTINGS: VoiceEngineSettings = {
  mode: 'auto',
  modeChosen: false,
  stt: 'moonshine',
  sttChosen: false,
  // Base, not tiny: the most accurate local recogniser that keeps up, measured (voiceMeasured.ts, #42)
  moonshineSize: 'base',
  sttGpu: true,
  kittenVoice: 'Bella',
  kokoroVoice: 'af_heart',
  economyModel: 'chat',
  economyModelChosen: false,
  // Off until he picks one: a local voice model is often chosen so nothing leaves the Mac
  economyToolsFallback: 'none',
  idleEndMinutes: 3,
};

/** Whether the user chose to keep their speech on this computer: economy, or a local recogniser picked. */
export function hearsOnDevice(settings: Pick<VoiceEngineSettings, 'mode' | 'stt' | 'sttChosen'>): boolean {
  return settings.mode === 'economy' || (Boolean(settings.sttChosen) && settings.stt !== 'gemini');
}

/**
 * What a conversation runs on now: Gemini Live when a key is there, unless the user chose the device (Live picked
 * outright still wins over a recogniser picked). Without a key, economy, and starting it says plainly which files
 * are missing.
 */
export function resolveVoiceMode(
  settings: Pick<VoiceEngineSettings, 'mode'> & Partial<Pick<VoiceEngineSettings, 'stt' | 'sttChosen'>>,
  { hasGeminiKey }: { hasGeminiKey: boolean },
): 'live' | 'economy' {
  if (!hasGeminiKey || settings.mode === 'economy') return 'economy';
  if (settings.mode === 'live') return 'live';
  return hearsOnDevice({ stt: 'moonshine', sttChosen: false, ...settings }) ? 'economy' : 'live';
}

/**
 * Stored settings as they are meant now. Before 'auto' existed every save wrote the default 'live', so a stored
 * 'live' the user never picked (no `modeChosen`) is the old default and becomes 'auto'; 'economy' was always a
 * choice and stays. A mode picked in Settings carries `modeChosen` and is kept as it is. Likewise a stored text
 * model 'fast' without `economyModelChosen` is the old default and becomes 'chat'.
 */
export function migrateVoiceEngineSettings(
  stored: Partial<VoiceEngineSettings> | null | undefined,
): VoiceEngineSettings {
  const merged = { ...DEFAULT_VOICE_ENGINE_SETTINGS, ...(stored ?? {}) };
  if (!stored?.modeChosen) {
    if (merged.mode === 'live') merged.mode = 'auto';
    merged.modeChosen = merged.mode === 'economy';
  }
  if (!['auto', 'live', 'economy'].includes(merged.mode)) merged.mode = 'auto';
  // The same for the text model: 'fast' was the default before 'chat'; 'local' was always a choice
  if (!stored?.economyModelChosen) {
    if (merged.economyModel === 'fast') merged.economyModel = 'chat';
    merged.economyModelChosen = merged.economyModel === 'local';
  }
  if (!['chat', 'fast', 'local'].includes(merged.economyModel)) merged.economyModel = 'chat';
  if (!['chat', 'fast', 'local', 'none'].includes(merged.economyToolsFallback)) merged.economyToolsFallback = 'none';
  return merged;
}

/**
 * The model that answered the last spoken turn, as "provider/model", and the voice model it stood in for when that one
 * refused the tools (#183). Kept in storage.session under VOICE_ANSWER_KEY; Settings › Voice engines shows it.
 */
export interface VoiceAnswerRecord {
  model: string;
  insteadOf?: string;
  at: number;
}
export const VOICE_ANSWER_KEY = 'voiceAnswer';

/** The local voice models (downloaded on first use, or packed by the setup scripts), and the wake word's Vosk model. */
export type VoiceModelId = 'kitten' | 'kokoro' | 'moonshine-tiny' | 'moonshine-base' | 'whisper-base' | 'vosk';

export interface InstalledVoiceModel {
  bytes: number;
  // Moonshine's float weights for the GPU are there too
  webgpu?: boolean;
  // Downloaded on first use into the extension's own storage, rather than packed into the build
  downloaded?: boolean;
}

export type InstalledVoiceModels = Partial<Record<VoiceModelId, InstalledVoiceModel>>;

// Download sizes, for Settings to show before anything is installed
export const VOICE_MODEL_SIZES_MB: Record<VoiceModelId, number> = {
  kitten: 28,
  kokoro: 97,
  'moonshine-tiny': 32,
  'moonshine-base': 67,
  'whisper-base': 80,
  vosk: 41,
};

const LOCAL_STT: LocalSttEngineId[] = ['moonshine', 'whisper', 'vosk'];
const TTS_ENGINES: VoiceTtsEngineId[] = ['system', 'kitten', 'kokoro', 'gemini'];

/** The model folder a local speech-to-text engine needs. */
export function sttModelId(engine: LocalSttEngineId, moonshineSize: MoonshineSize): VoiceModelId {
  if (engine === 'moonshine') return moonshineSize === 'base' ? 'moonshine-base' : 'moonshine-tiny';
  return engine === 'whisper' ? 'whisper-base' : 'vosk';
}

export interface SttChoice {
  engine: LocalSttEngineId;
  // The model folder (Moonshine and Whisper; Vosk uses the wake word's)
  model?: 'moonshine-tiny' | 'moonshine-base' | 'whisper-base';
  // Run on the graphics card: allowed in settings and its weights installed
  webgpu: boolean;
  // Whisper's two-letter language; the other recognisers only know English
  language?: string;
}

/** A language tag as Whisper names it: en-NG is en, cmn-CN is zh. */
export function whisperLanguage(tag: string): string {
  const code = tag.split('-')[0].toLowerCase();
  return code === 'cmn' ? 'zh' : code;
}

/**
 * The local recogniser to use, with its model folder and device; null when none is installed. `hearing` is for
 * words the user speaks to Ava (dictation, a conversation), where accuracy counts: Whisper replaces a Moonshine
 * nobody picked, and any recogniser for a language other than English. Always-on listening leaves it out.
 */
export function localSttChoice(
  settings: VoiceEngineSettings,
  installed: InstalledVoiceModels,
  hearing?: { language: string },
  // The user's language, which Whisper is always told so it never guesses another; the hearing language by default
  userLanguage: string | undefined = hearing?.language,
): SttChoice | null {
  let engine = economyStt(settings, installed);
  if (!engine) return null;
  const wanted = hearing && whisperLanguage(hearing.language);
  if (wanted && installed['whisper-base'] && (!settings.sttChosen || wanted !== 'en')) engine = 'whisper';
  const language = userLanguage ? whisperLanguage(userLanguage) : undefined;
  if (engine === 'vosk') return { engine, webgpu: false };
  let model = sttModelId(engine, settings.moonshineSize) as NonNullable<SttChoice['model']>;
  // The chosen Moonshine size is not installed but the other one is
  if (engine === 'moonshine' && !installed[model]) {
    model = installed['moonshine-tiny'] ? 'moonshine-tiny' : 'moonshine-base';
  }
  return {
    engine,
    model,
    webgpu: settings.sttGpu && Boolean(installed[model]?.webgpu),
    ...(engine === 'whisper' && language ? { language } : {}),
  };
}

/**
 * Who hears in an economy conversation: the engine chosen when it is local and installed, else the first local
 * engine installed (Moonshine, then Whisper, then Vosk); null when none is.
 */
export function economyStt(settings: VoiceEngineSettings, installed: InstalledVoiceModels): LocalSttEngineId | null {
  // Either size of Moonshine counts: tiny stays installed for people who had it before base was the default
  const has = (engine: LocalSttEngineId) =>
    engine === 'moonshine'
      ? Boolean(installed['moonshine-tiny'] || installed['moonshine-base'])
      : Boolean(installed[sttModelId(engine, settings.moonshineSize)]);
  if (settings.stt !== 'gemini' && has(settings.stt)) return settings.stt;
  // The chosen size of Moonshine is missing but the other is there
  if (settings.stt === 'moonshine' && (installed['moonshine-tiny'] || installed['moonshine-base'])) return 'moonshine';
  return LOCAL_STT.find(has) ?? null;
}

/**
 * Who speaks in an economy conversation: a local voice chosen and installed, else KittenTTS when installed, else
 * the system's voices. Never Gemini: economy mode sends nothing to a paid voice.
 */
export function economyTts(
  engine: VoiceTtsEngineId,
  installed: InstalledVoiceModels,
  // The user picked this engine (the system voices are also the untouched default, which a conversation improves on)
  chosen = true,
): 'kitten' | 'kokoro' | 'system' {
  if ((engine === 'kitten' || engine === 'kokoro') && installed[engine]) return engine;
  if (engine === 'system' && chosen) return 'system';
  return installed.kitten ? 'kitten' : 'system';
}

/** A stored engine name, checked: anything unknown is the system's voices. */
export function voiceTtsEngine(value: unknown): VoiceTtsEngineId {
  return TTS_ENGINES.includes(value as VoiceTtsEngineId) ? (value as VoiceTtsEngineId) : 'system';
}

/** The voice to use with a local engine: the one chosen when it is one of the engine's. */
export function localVoice(engine: LocalTtsEngineId, settings: VoiceEngineSettings): string {
  if (engine === 'kokoro') {
    return (KOKORO_VOICES as readonly string[]).includes(settings.kokoroVoice) ? settings.kokoroVoice : 'af_heart';
  }
  return (KITTEN_VOICES as readonly string[]).includes(settings.kittenVoice) ? settings.kittenVoice : 'Bella';
}

/** How one chat hears and speaks, over Settings; a field left out or null keeps Settings. */
export interface ThreadVoice {
  hear?: SttEngineId | null;
  speak?: VoiceTtsEngineId | null;
  // BCP-47, like Settings › Voice and language
  language?: string | null;
}

/** The engine settings for a chat: Live hears and speaks with Gemini, so any local choice means economy. */
export function threadVoiceEngines(settings: VoiceEngineSettings, voice?: ThreadVoice | null): VoiceEngineSettings {
  if (voice?.hear === 'gemini') return { ...settings, mode: 'live', modeChosen: true, stt: 'gemini', sttChosen: true };
  if (!voice?.hear) {
    if (!voice?.speak) return settings;
    // Gemini speaks only in Live, and any other voice only on the device
    return { ...settings, mode: voice.speak === 'gemini' ? 'live' : 'economy', modeChosen: true };
  }
  return { ...settings, mode: 'economy', modeChosen: true, stt: voice.hear, sttChosen: true };
}

/** The voice output settings for a chat. */
export function threadTts<T extends { engine: string; engineChosen?: boolean }>(tts: T, voice?: ThreadVoice | null): T {
  return voice?.speak ? { ...tts, engine: voice.speak, engineChosen: true } : tts;
}

export type VoiceEngineSettingsStorage = BaseStorage<VoiceEngineSettings> & {
  getSettings: () => Promise<VoiceEngineSettings>;
  updateSettings: (changes: Partial<VoiceEngineSettings>) => Promise<void>;
  /** The engine answers are spoken with: the one setting shared with Settings › Voice output. */
  getTtsEngine: () => Promise<VoiceTtsEngineId>;
  setTtsEngine: (engine: VoiceTtsEngineId) => Promise<void>;
};

const storage = createStorage<VoiceEngineSettings>('voice-engine-settings', DEFAULT_VOICE_ENGINE_SETTINGS, {
  storageEnum: StorageEnum.Local,
  liveUpdate: true,
});

export const voiceEngineSettingsStore: VoiceEngineSettingsStorage = {
  ...storage,
  async getSettings() {
    return migrateVoiceEngineSettings(await storage.get());
  },
  async updateSettings(changes) {
    await storage.set({ ...(await voiceEngineSettingsStore.getSettings()), ...changes });
  },
  async getTtsEngine() {
    return voiceTtsEngine((await ttsSettingsStore.getSettings()).engine);
  },
  async setTtsEngine(engine) {
    const current = await ttsSettingsStore.getSettings();
    // TtsEngineId in ttsSettings.ts lists only WS2's two engines until it is widened to VoiceTtsEngineId
    await ttsSettingsStore.set({ ...current, engine, engineChosen: true } as unknown as TtsSettingsConfig);
  },
};

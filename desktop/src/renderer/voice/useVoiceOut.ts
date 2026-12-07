import { useCallback, useEffect, useMemo, useState } from 'react';
import { text, useSettingsRecord } from '../views/settings-common/record';
import { DEFAULT_VOICE_LANGUAGE } from '../views/settings-voice/lists';
import { readAloudOf } from './speakable';
import type { ReadAloud } from './speakable';
import { AudioSpeaker, WebAudioOut } from './player';
import { IDLE, Speaker, voiceFor } from './speaker';
import { engineVoiceFor, isNatural } from './natural';
import type { SpeakOptions, SpeakerState } from './speaker';

// The voice he chose (a Mac voice, or `kokoro:<voice>` for Ava's natural voice): about this Mac, so it is kept in the
// window, not in the records shared with Chrome
export const MAC_VOICE_KEY = 'ava.macVoice';

export const chosenMacVoice = (): string | null => localStorage.getItem(MAC_VOICE_KEY);
export const chooseMacVoice = (uri: string | null) =>
  uri ? localStorage.setItem(MAC_VOICE_KEY, uri) : localStorage.removeItem(MAC_VOICE_KEY);

/** The Mac's voices, as they load (the list fills in a moment after the window opens). */
export function useMacVoices(): SpeechSynthesisVoice[] {
  const [voices, setVoices] = useState<SpeechSynthesisVoice[]>(() => window.speechSynthesis?.getVoices() ?? []);
  useEffect(() => {
    const synth = window.speechSynthesis;
    if (!synth) return;
    const read = () => setVoices(synth.getVoices());
    synth.addEventListener('voiceschanged', read);
    read();
    return () => synth.removeEventListener('voiceschanged', read);
  }, []);
  return voices;
}

// "Hear it" in Settings speaks on the same Mac voice: it asks the chat's voice to stop first
export const VOICE_STOP_EVENT = 'ava-voice-stop';

export interface VoiceOut {
  state: SpeakerState;
  // His voice settings were read (until then, nothing is read aloud by itself)
  ready: boolean;
  readAloud: ReadAloud;
  speak: (lineId: string, words: string) => void;
  // Whether she is paused now
  pause: () => boolean;
  resume: () => void;
  skip: () => void;
  stop: () => void;
  // His language (voice-identity), which listening uses too
  lang: string;
  // How loud her voice is playing now; null when macOS plays it (the system voice), so the window cannot know
  level: () => number | null;
  // Her sentences of the last `withinMs`, so words of hers heard back are not taken for his
  spokenWithin: (withinMs: number) => string[];
}

/** Ava's voice for the chat (docs/desktop-voice.md, V1), with his rate, language and Mac voice. */
export function useVoiceOut(): VoiceOut {
  const [state, setState] = useState<SpeakerState>(IDLE);
  // Her voice is played by the window (player.ts) so the echo canceller can take it out of the microphone; the
  // system voice (macOS plays it) is the fallback when the Mac voice cannot render a line
  const speakers = useMemo(() => {
    const system = window.speechSynthesis
      ? new Speaker(window.speechSynthesis, words => new SpeechSynthesisUtterance(words))
      : null;
    const fallback: { options: SpeakOptions | null } = { options: null };
    const played = window.ava?.speak
      ? new AudioSpeaker(
          async (text, voice, lang, rate) => {
            const reply = await window.ava.speak(text, voice, lang, rate);
            if (!reply.ok) throw new Error(reply.message);
            return reply.audio;
          },
          new WebAudioOut(),
          (lineId, rest) => fallback.options && system?.speak(lineId, rest, fallback.options),
        )
      : null;
    return { system, played, fallback };
  }, []);
  // The one speaking now, else the one that speaks next
  const active = useCallback(
    () =>
      speakers.system && speakers.system.current.status !== 'idle'
        ? speakers.system
        : (speakers.played ?? speakers.system),
    [speakers],
  );
  useEffect(() => {
    const { system, played } = speakers;
    const show = () => setState(active()?.current ?? IDLE);
    const off = [system?.subscribe(show), played?.subscribe(show)];
    return () => {
      off.forEach(unsubscribe => unsubscribe?.());
      system?.stop();
      played?.dispose();
    };
  }, [speakers, active]);
  const stopAll = useCallback(() => {
    // Sentences still being made for what she was saying are dropped, so the next answer is not behind them
    if (speakers.played && speakers.played.current.status !== 'idle') void window.ava?.speakStop?.();
    speakers.played?.stop();
    speakers.system?.stop();
  }, [speakers]);
  useEffect(() => {
    window.addEventListener(VOICE_STOP_EVENT, stopAll);
    return () => window.removeEventListener(VOICE_STOP_EVENT, stopAll);
  }, [stopAll]);
  const tts = useSettingsRecord('tts-settings');
  const identity = useSettingsRecord('voice-identity');
  const ttsValue = tts.loaded.state === 'ok' ? (tts.loaded.data ?? {}) : {};
  const lang =
    identity.loaded.state === 'ok' && identity.loaded.data
      ? text(identity.loaded.data, 'language', DEFAULT_VOICE_LANGUAGE)
      : DEFAULT_VOICE_LANGUAGE;
  const rate = typeof ttsValue.rate === 'number' ? ttsValue.rate : 1;
  const voices = useMacVoices();

  const speak = useCallback(
    (lineId: string, words: string) => {
      stopAll();
      const chosen = chosenMacVoice();
      // The system voice (the last fallback) never gets a natural voice's name
      const voice = voiceFor(voices, isNatural(chosen) ? null : chosen, lang);
      const options = { rate, lang, voice, engineVoice: engineVoiceFor(chosen, voice) };
      speakers.fallback.options = options;
      (speakers.played ?? speakers.system)?.speak(lineId, words, options);
    },
    [speakers, stopAll, rate, lang, voices],
  );
  return {
    state,
    ready: tts.loaded.state !== 'loading',
    readAloud: readAloudOf(ttsValue.readAloud),
    speak,
    pause: useCallback(() => {
      const now = active();
      now?.pause();
      return now?.current.status === 'paused';
    }, [active]),
    resume: useCallback(() => active()?.resume(), [active]),
    skip: useCallback(() => active()?.skip(), [active]),
    stop: stopAll,
    // His language (voice-identity), which listening uses too
    lang,
    level: useCallback(() => {
      const now = active();
      return now && now === speakers.played ? speakers.played.level() : null;
    }, [speakers, active]),
    spokenWithin: useCallback((withinMs: number) => speakers.played?.spokenWithin(withinMs) ?? [], [speakers]),
  };
}

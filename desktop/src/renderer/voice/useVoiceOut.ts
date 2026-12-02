import { useCallback, useEffect, useMemo, useState } from 'react';
import { text, useSettingsRecord } from '../views/settings-common/record';
import { DEFAULT_VOICE_LANGUAGE } from '../views/settings-voice/lists';
import { readAloudOf } from './speakable';
import type { ReadAloud } from './speakable';
import { IDLE, Speaker, voiceFor } from './speaker';
import type { SpeakerState } from './speaker';

// The Mac voice he chose: about this Mac, so it is kept in the window, not in the records shared with Chrome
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
  pause: () => void;
  resume: () => void;
  skip: () => void;
  stop: () => void;
  // His language (voice-identity), which listening uses too
  lang: string;
}

/** Ava's voice for the chat (docs/desktop-voice.md, V1), with his rate, language and Mac voice. */
export function useVoiceOut(): VoiceOut {
  const speaker = useMemo(
    () =>
      window.speechSynthesis ? new Speaker(window.speechSynthesis, words => new SpeechSynthesisUtterance(words)) : null,
    [],
  );
  const [state, setState] = useState<SpeakerState>(IDLE);
  useEffect(() => {
    if (!speaker) return;
    const unsubscribe = speaker.subscribe(setState);
    return () => {
      unsubscribe();
      speaker.stop();
    };
  }, [speaker]);
  useEffect(() => {
    const stop = () => speaker?.stop();
    window.addEventListener(VOICE_STOP_EVENT, stop);
    return () => window.removeEventListener(VOICE_STOP_EVENT, stop);
  }, [speaker]);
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
    (lineId: string, words: string) =>
      speaker?.speak(lineId, words, { rate, lang, voice: voiceFor(voices, chosenMacVoice(), lang) }),
    [speaker, rate, lang, voices],
  );
  return {
    state,
    ready: tts.loaded.state !== 'loading',
    readAloud: readAloudOf(ttsValue.readAloud),
    speak,
    pause: useCallback(() => speaker?.pause(), [speaker]),
    resume: useCallback(() => speaker?.resume(), [speaker]),
    skip: useCallback(() => speaker?.skip(), [speaker]),
    stop: useCallback(() => speaker?.stop(), [speaker]),
    // His language (voice-identity), which listening uses too
    lang,
  };
}

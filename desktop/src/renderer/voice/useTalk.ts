import { listenModelFor } from '@protocol';
import { useCallback, useEffect, useRef, useState } from 'react';
import { LiveMic } from './recorder';
import { text, useSettingsRecord } from '../views/settings-common/record';
import { TALK_RATE, TalkLoop } from './talk';
import type { TalkPhase, TurnPatience } from './talk';
import { LIVE_MODEL, liveVoiceOf } from '../../shared/live';
import { LivePlayer } from './live-player';
import { LiveTalk } from './live-talk';
import type { VoiceLine } from './live-talk';

// Which voice Hands-free talks with (Settings › Voice): Gemini Live (default) or the voices on this Mac
export const TALK_ENGINE_KEY = 'ava.talkEngine';
export type TalkEngine = 'live' | 'mac';
export const talkEngine = (): TalkEngine => (localStorage.getItem(TALK_ENGINE_KEY) === 'mac' ? 'mac' : 'live');

/**
 * Talking with Ava in the chat (V3): one click starts, and it carries on (listen, write down, send, read the answer
 * aloud, listen) until Stop or Escape. Leaving the chat for another page does not end it (#434). Words are written down on this Mac, as with the Talk button.
 */
export function useTalk(opts: {
  lang: string;
  send: (text: string) => void;
  stopSpeaking: () => void;
  pauseSpeaking: () => boolean;
  resumeSpeaking: () => void;
  // Ava's voice: whether she is reading aloud now (paused counts), and whether sound is coming out
  speaking: boolean;
  playing: boolean;
  // How loud her voice plays now, null when the window cannot know (the system voice)
  level: () => number | null;
  // Her sentences of the last moments
  spokenWithin: (withinMs: number) => string[];
  // The chat is working on his message
  working: boolean;
  // The newest line from Ava (an answer, a question, a note), undefined while his own line is the newest
  lastReply: string | undefined;
  // The live voice's way to Ava's tools: his request goes to the chat, her answer comes back as text
  ask: (request: string) => Promise<string>;
  // What was said in a live conversation, kept in the chat (#434)
  record?: (lines: VoiceLine[]) => void;
}) {
  const [phase, setPhase] = useState<TalkPhase>('off');
  // How long a pause ends his turn: his "How long Ava waits for you to finish"
  const meeting = useSettingsRecord('meeting-settings');
  const patience = useRef<TurnPatience>('normal');
  patience.current =
    meeting.loaded.state === 'ok' && meeting.loaded.data
      ? (text(meeting.loaded.data, 'turnPatience', 'normal') as TurnPatience)
      : 'normal';
  // Her live voice: Settings › Voice › Live voice, the same as the extension's
  const identity = useSettingsRecord('voice-identity');
  const liveVoice = useRef<string | null>(null);
  liveVoice.current =
    identity.loaded.state === 'ok' && identity.loaded.data ? text(identity.loaded.data, 'liveVoice', '') : null;
  const [error, setError] = useState<string | null>(null);
  const latest = useRef(opts);
  latest.current = opts;
  const mic = useRef<LiveMic | null>(null);
  // Bumped by stop: a microphone that opens after it (the permission prompt can take a while) is closed again
  const opening = useRef(0);
  const [starting, setStarting] = useState(false);
  const loop = useRef<TalkLoop | null>(null);
  if (!loop.current) {
    loop.current = new TalkLoop({
      transcribe: async samples => {
        const { lang } = latest.current;
        const reply = await window.ava.transcribe(listenModelFor(lang), lang, samples);
        if (!reply.ok) throw new Error(reply.message);
        return reply.text;
      },
      // Semantic end of turn (V6): unknown when the model is not downloaded or Ava Brain is off
      endOfTurn: async samples =>
        window.ava?.endOfTurn
          ? // The model hears the last 8 seconds
            window.ava.endOfTurn(samples.slice(Math.max(0, samples.length - 8 * TALK_RATE))).catch(() => null)
          : null,
      send: text => latest.current.send(text),
      stopSpeaking: () => latest.current.stopSpeaking(),
      pauseSpeaking: () => latest.current.pauseSpeaking(),
      resumeSpeaking: () => latest.current.resumeSpeaking(),
      spokenRecently: withinMs => latest.current.spokenWithin(withinMs),
      onPhase: setPhase,
      onError: setError,
      later: (run, ms) => void setTimeout(run, ms),
    });
  }

  // The live voice (V7); `liveOn` says whether the open microphone feeds it or the loop above
  const [notice, setNotice] = useState<string | null>(null);
  const liveTalk = useRef<LiveTalk | null>(null);
  const liveOn = useRef(false);
  if (!liveTalk.current && typeof window !== 'undefined' && window.ava) {
    liveTalk.current = new LiveTalk({
      bridge: window.ava,
      player: new LivePlayer(),
      ask: request => latest.current.ask(request),
      record: lines => latest.current.record?.(lines),
      onPhase: phase => {
        if (!liveOn.current) return;
        setPhase(phase);
        // The connection gave up (said in onError): the microphone closes too
        if (phase === 'off' && mic.current) {
          liveOn.current = false;
          mic.current.stop();
          mic.current = null;
        }
      },
      onError: setError,
    });
  }

  const stop = useCallback(() => {
    opening.current++;
    setStarting(false);
    loop.current?.stop();
    if (liveOn.current) {
      liveOn.current = false;
      liveTalk.current?.stop();
      setPhase('off');
    }
    mic.current?.stop();
    mic.current = null;
  }, []);

  const start = useCallback(async () => {
    if (mic.current || loop.current?.current !== 'off' || liveOn.current) return;
    const ticket = ++opening.current;
    setError(null);
    setNotice(null);
    setStarting(true);
    // Gemini Live first; the voices on this Mac when it cannot start (no Gemini key, offline), saying why
    let useLive = false;
    if (talkEngine() === 'live' && liveTalk.current) {
      liveOn.current = true;
      const reply = await liveTalk.current.start({
        model: LIVE_MODEL,
        voice: liveVoiceOf(liveVoice.current),
        language: latest.current.lang,
        patience: patience.current,
      });
      if (ticket !== opening.current) {
        liveOn.current = false;
        liveTalk.current.stop();
        return;
      }
      useLive = reply.ok;
      if (!reply.ok) {
        liveOn.current = false;
        setNotice(`${reply.message} Ava uses the voice on this Mac instead.`);
      }
    }
    const live = new LiveMic();
    try {
      await live.start(samples =>
        useLive
          ? liveTalk.current?.frame(samples)
          : loop.current?.frame(samples, latest.current.playing, latest.current.level()),
      );
    } catch {
      if (useLive) {
        liveTalk.current?.stop();
        liveOn.current = false;
        setPhase('off');
      }
      if (ticket !== opening.current) return;
      setStarting(false);
      setError('The microphone is off for Ava. Turn it on in System Settings › Privacy & Security › Microphone.');
      return;
    }
    if (ticket !== opening.current) return live.stop();
    setStarting(false);
    mic.current = live;
    if (useLive) setPhase('listening');
    else loop.current?.start(patience.current);
  }, []);

  // Ava's voice and the chat tell the loop where the turn is
  useEffect(() => {
    if (opts.speaking) loop.current?.speechStarted();
    else loop.current?.speechEnded();
  }, [opts.speaking]);
  const wasWorking = useRef(opts.working);
  useEffect(() => {
    if (wasWorking.current && !opts.working) loop.current?.answered();
    wasWorking.current = opts.working;
  }, [opts.working]);
  // A question, a note or an error ends the turn too, not only an answer: he can reply by voice
  useEffect(() => {
    if (opts.lastReply) loop.current?.answered();
  }, [opts.lastReply]);
  useEffect(() => stop, [stop]);

  return {
    phase,
    on: phase !== 'off',
    starting,
    error,
    // Why the live voice is not the one talking now, when it could not start
    notice,
    start,
    stop,
    dismissError: () => setError(null),
  };
}

export type Talk = ReturnType<typeof useTalk>;

export const TALK_LINES: Record<Exclude<TalkPhase, 'off'>, string> = {
  listening: 'Listening… just talk.',
  hearing: 'Hearing you…',
  writing: 'Writing it down…',
  waiting: 'Ava is thinking…',
  speaking: 'Ava is speaking. Just talk to cut in.',
};

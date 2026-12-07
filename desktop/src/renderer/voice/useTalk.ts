import { listenModelFor } from '@protocol';
import { useCallback, useEffect, useRef, useState } from 'react';
import { LiveMic } from './recorder';
import { text, useSettingsRecord } from '../views/settings-common/record';
import { TALK_RATE, TalkLoop } from './talk';
import type { TalkPhase, TurnPatience } from './talk';

/**
 * Talking with Ava in the chat (V3): one click starts, and it carries on (listen, write down, send, read the answer
 * aloud, listen) until Stop, Escape, or leaving the chat. Words are written down on this Mac, as with the Talk button.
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
}) {
  const [phase, setPhase] = useState<TalkPhase>('off');
  // How long a pause ends his turn: his "How long Ava waits for you to finish"
  const meeting = useSettingsRecord('meeting-settings');
  const patience = useRef<TurnPatience>('normal');
  patience.current =
    meeting.loaded.state === 'ok' && meeting.loaded.data
      ? (text(meeting.loaded.data, 'turnPatience', 'normal') as TurnPatience)
      : 'normal';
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

  const stop = useCallback(() => {
    opening.current++;
    setStarting(false);
    loop.current?.stop();
    mic.current?.stop();
    mic.current = null;
  }, []);

  const start = useCallback(async () => {
    if (mic.current || loop.current?.current !== 'off') return;
    const ticket = ++opening.current;
    setError(null);
    setStarting(true);
    const live = new LiveMic();
    try {
      await live.start(samples => loop.current?.frame(samples, latest.current.playing, latest.current.level()));
    } catch {
      if (ticket !== opening.current) return;
      setStarting(false);
      setError('The microphone is off for Ava. Turn it on in System Settings › Privacy & Security › Microphone.');
      return;
    }
    if (ticket !== opening.current) return live.stop();
    setStarting(false);
    mic.current = live;
    loop.current?.start(patience.current);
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

  return { phase, on: phase !== 'off', starting, error, start, stop, dismissError: () => setError(null) };
}

export type Talk = ReturnType<typeof useTalk>;

export const TALK_LINES: Record<Exclude<TalkPhase, 'off'>, string> = {
  listening: 'Listening… just talk.',
  hearing: 'Hearing you…',
  writing: 'Writing it down…',
  waiting: 'Ava is thinking…',
  speaking: 'Ava is speaking. Just talk to cut in.',
};

import { listenModelFor } from '@protocol';
import { useCallback, useEffect, useRef, useState } from 'react';
import { LiveMic } from './recorder';
import { TalkLoop } from './talk';
import type { TalkPhase } from './talk';

/**
 * Talking with Ava in the chat (V3): one click starts, and it carries on (listen, write down, send, read the answer
 * aloud, listen) until Stop, Escape, or leaving the chat. Words are written down on this Mac, as with the Talk button.
 */
export function useTalk(opts: {
  lang: string;
  send: (text: string) => void;
  stopSpeaking: () => void;
  // Ava's voice: whether she is reading aloud now
  speaking: boolean;
  // The chat is working on his message
  working: boolean;
}) {
  const [phase, setPhase] = useState<TalkPhase>('off');
  const [error, setError] = useState<string | null>(null);
  const latest = useRef(opts);
  latest.current = opts;
  const mic = useRef<LiveMic | null>(null);
  const loop = useRef<TalkLoop | null>(null);
  if (!loop.current) {
    loop.current = new TalkLoop({
      transcribe: async samples => {
        const { lang } = latest.current;
        const reply = await window.ava.transcribe(listenModelFor(lang), lang, samples);
        if (!reply.ok) throw new Error(reply.message);
        return reply.text;
      },
      send: text => latest.current.send(text),
      stopSpeaking: () => latest.current.stopSpeaking(),
      onPhase: setPhase,
      onError: setError,
      later: (run, ms) => void setTimeout(run, ms),
    });
  }

  const stop = useCallback(() => {
    loop.current?.stop();
    mic.current?.stop();
    mic.current = null;
  }, []);

  const start = useCallback(async () => {
    setError(null);
    const live = new LiveMic();
    try {
      await live.start(samples => loop.current?.frame(samples));
    } catch {
      setError('The microphone is off for Ava. Turn it on in System Settings › Privacy & Security › Microphone.');
      return;
    }
    mic.current = live;
    loop.current?.start();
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
  useEffect(() => stop, [stop]);

  return { phase, on: phase !== 'off', error, start, stop, dismissError: () => setError(null) };
}

export type Talk = ReturnType<typeof useTalk>;

export const TALK_LINES: Record<Exclude<TalkPhase, 'off'>, string> = {
  listening: 'Listening… just talk.',
  hearing: 'Hearing you…',
  writing: 'Writing it down…',
  waiting: 'Ava is thinking…',
  speaking: 'Ava is speaking. Talk to interrupt her.',
};

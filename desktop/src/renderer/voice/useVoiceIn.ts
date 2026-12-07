import { DESKTOP_VOICE_ROUTES, desktopVoiceModelsReplySchema, listenModelFor } from '@protocol';
import type { ListenModelStatusWire, VoiceModelId } from '@protocol';
import { useCallback, useEffect, useRef, useState } from 'react';
import { callView } from '../views/ui';
import { LISTEN_MAX_SAMPLES, MicRecorder, samplesOf } from './recorder';

/**
 * Listening in the chat (docs/desktop-voice.md, V2): a click starts the microphone, a second click (or Enter) stops
 * it, and Ava Brain's local model writes the words down. The model is fetched only after he saw its size and said yes.
 */

export type ListenStatus = 'idle' | 'asking' | 'recording' | 'writing';

export const MODEL_NAMES: Record<VoiceModelId, string> = {
  'moonshine-base': 'Moonshine (English)',
  'whisper-base': 'Whisper (many languages)',
  kokoro: 'Natural voice (Kokoro)',
  'smart-turn': 'Smart pauses',
};

export const megabytes = (bytes: number) => `${Math.round(bytes / 1_000_000)} MB`;

/** The speech models Ava Brain has, and his click to fetch or remove one. */
export function useListenModels(watch: boolean) {
  const [models, setModels] = useState<ListenModelStatusWire[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const read = useCallback(async (path: string = DESKTOP_VOICE_ROUTES.models, body: unknown = {}) => {
    try {
      const reply = await callView(path, body, desktopVoiceModelsReplySchema);
      setModels(reply.models);
      setError(null);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Ava Brain did not answer.');
    }
  }, []);
  const downloading = models?.some(model => model.downloading) ?? false;
  useEffect(() => {
    if (!watch) return;
    void read();
    if (!downloading) return;
    const timer = setInterval(() => void read(), 1000);
    return () => clearInterval(timer);
  }, [watch, downloading, read]);
  return {
    models,
    error,
    reload: read,
    // His click on a button that showed the size
    download: (id: VoiceModelId) => read(DESKTOP_VOICE_ROUTES.download, { id, confirmed: true }),
    remove: (id: VoiceModelId) => read(DESKTOP_VOICE_ROUTES.remove, { id }),
  };
}

/**
 * Whether the Mac itself writes down his language (docs/desktop-voice.md, V5): then no model is downloaded or asked
 * for. null while the main process is being asked.
 */
export function useMacListening(lang: string, again = 0): boolean | null {
  const [ready, setReady] = useState<{ lang: string; ok: boolean } | null>(null);
  useEffect(() => {
    let live = true;
    const ask = window.ava?.listenReady;
    if (!ask) {
      setReady({ lang, ok: false });
      return;
    }
    ask(lang).then(
      ok => live && setReady({ lang, ok }),
      () => live && setReady({ lang, ok: false }),
    );
    return () => {
      live = false;
    };
  }, [lang, again]);
  return ready && ready.lang === lang ? ready.ok : null;
}

export function useVoiceIn(lang: string, onText: (text: string, send: boolean) => void) {
  const id = listenModelFor(lang);
  const [status, setStatus] = useState<ListenStatus>('idle');
  // Asked again each time he finishes with the mic, so a helper that failed once is not written off
  const [finished, setFinished] = useState(0);
  useEffect(() => {
    if (status === 'idle') setFinished(count => count + 1);
  }, [status]);
  const mac = useMacListening(lang, finished);
  const [error, setError] = useState<string | null>(null);
  const listen = useListenModels(status !== 'recording' && status !== 'writing');
  const model = listen.models?.find(item => item.id === id) ?? null;
  // Something writes his words down: the Mac itself, or the model he downloaded
  const ready = mac === true || model?.installed === true;
  const textRef = useRef(onText);
  textRef.current = onText;
  const finishRef = useRef<(send: boolean) => Promise<void>>(async () => undefined);
  const recorder = useRef<MicRecorder | null>(null);
  if (!recorder.current) recorder.current = new MicRecorder(() => void finishRef.current(false));

  const start = useCallback(async () => {
    setError(null);
    try {
      // A second click while macOS is still asking starts nothing
      if (await recorder.current!.start()) setStatus('recording');
    } catch {
      setStatus('idle');
      setError('The microphone is off for Ava. Turn it on in System Settings › Privacy & Security › Microphone.');
    }
  }, []);

  const finish = useCallback(
    async (send: boolean) => {
      if (!recorder.current?.recording) return;
      setStatus('writing');
      try {
        const recording = await recorder.current.stop();
        // Dropped (Escape) while it was stopping: nothing to write down
        if (recording.size === 0) return setStatus('idle');
        const samples = (await samplesOf(recording)).subarray(0, LISTEN_MAX_SAMPLES);
        // A click with nothing said: nothing to write down
        if (samples.length < 1600) return setStatus('idle');
        const reply = await window.ava.transcribe(id, lang, samples);
        if (!reply.ok) setError(reply.message);
        else if (!reply.text) setError('I didn’t catch any words. Try again a little closer to the Mac.');
        else textRef.current(reply.text, send);
      } catch {
        setError('That recording could not be read. Try again.');
      }
      setStatus('idle');
    },
    [id, lang],
  );
  finishRef.current = finish;

  const cancel = useCallback(() => {
    recorder.current?.cancel();
    setStatus(current => (current === 'recording' || current === 'asking' ? 'idle' : current));
  }, []);
  useEffect(() => () => recorder.current?.cancel(), []);

  /** The mic button: asks for the model first if it is not here, else starts or stops listening. */
  const toggle = useCallback(() => {
    if (status === 'recording') return void finish(false);
    if (status === 'writing') return;
    if (!ready) {
      setError(null);
      // Ava Brain may have been starting when the window first asked: ask again
      if (!listen.models || listen.error) void listen.reload();
      setStatus(current => (current === 'asking' ? 'idle' : 'asking'));
      return;
    }
    void start();
  }, [status, ready, finish, start, listen]);

  // Once the model he said yes to is here, the question goes; the microphone waits for his next click
  useEffect(() => {
    if (status === 'asking' && ready) setStatus('idle');
  }, [status, ready]);

  return {
    status,
    error,
    model,
    ready,
    modelError: listen.error,
    toggle,
    finish,
    cancel,
    download: () => listen.download(id),
    dismissError: () => setError(null),
  };
}

export type VoiceIn = ReturnType<typeof useVoiceIn>;

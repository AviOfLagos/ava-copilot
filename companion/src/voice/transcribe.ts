import { fail } from '../errors';
import type { ListenModelId, ListenModels } from './models';

/**
 * His words, written down on this Mac (docs/desktop-voice.md, V2): the window records, sends the samples here, and a
 * local model in Ava Brain writes them down. transformers.js reads only the files `ListenModels` checked; it never
 * fetches anything itself.
 */

export const SAMPLE_RATE = 16_000;
// One thing said, not a dictation session: a minute at most
export const MAX_SECONDS = 60;

type Recognizer = (audio: Float32Array, options?: Record<string, unknown>) => Promise<unknown>;

export interface TranscriberDeps {
  models: ListenModels;
  // Tests give a stand-in; the real one loads transformers.js on first use
  load?: (dir: string, id: ListenModelId) => Promise<Recognizer>;
}

async function loadTransformers(dir: string, id: ListenModelId): Promise<Recognizer> {
  const { env, pipeline } = await import('@huggingface/transformers');
  env.allowRemoteModels = false;
  env.allowLocalModels = true;
  env.localModelPath = `${dir}/`;
  env.useBrowserCache = false;
  const recognizer = await pipeline('automatic-speech-recognition', id, { device: 'cpu', dtype: 'q8' });
  return recognizer as unknown as Recognizer;
}

export class Transcriber {
  private readonly loaded = new Map<ListenModelId, Promise<Recognizer>>();
  // One at a time: a second recording waits for the first rather than doubling the memory
  private queue: Promise<unknown> = Promise.resolve();

  constructor(private readonly deps: TranscriberDeps) {}

  private recognizer(id: ListenModelId): Promise<Recognizer> {
    let pending = this.loaded.get(id);
    if (!pending) {
      pending = (this.deps.load ?? loadTransformers)(this.deps.models.dir, id);
      // A failed load is tried again next time, not remembered
      pending.catch(() => this.loaded.delete(id));
      this.loaded.set(id, pending);
    }
    return pending;
  }

  /** The words in 16 kHz mono samples, in his language. */
  async transcribe(id: ListenModelId, audio: Float32Array, language: string): Promise<string> {
    if (!(await this.deps.models.isInstalled(id))) {
      fail('not_found', 'The speech model is not on this Mac yet. Download it in Settings › Voice.');
    }
    if (audio.length === 0) return '';
    if (audio.length > SAMPLE_RATE * MAX_SECONDS) fail('invalid', 'That recording is longer than a minute.');
    const run = this.queue.then(async () => {
      const recognize = await this.recognizer(id);
      const options =
        id === 'whisper-base' ? { language: whisperLanguage(language), task: 'transcribe' } : ({} as const);
      const output = await recognize(audio, options);
      return textOf(output);
    });
    this.queue = run.catch(() => undefined);
    return run;
  }
}

function textOf(output: unknown): string {
  const first = Array.isArray(output) ? output[0] : output;
  const text = (first as { text?: unknown } | undefined)?.text;
  return typeof text === 'string' ? text.trim() : '';
}

/** Whisper takes a language name or code; his setting is a tag like "pt-BR". */
export const whisperLanguage = (language: string): string => language.toLowerCase().split(/[-_]/)[0] || 'en';

/** The window's samples: little-endian 32-bit floats, base64. */
export function samplesFromBase64(base64: string): Float32Array {
  const bytes = Buffer.from(base64, 'base64');
  if (bytes.length % 4 !== 0) fail('invalid', 'The recording is not valid.');
  const samples = new Float32Array(bytes.length / 4);
  for (let i = 0; i < samples.length; i++) samples[i] = bytes.readFloatLE(i * 4);
  return samples;
}

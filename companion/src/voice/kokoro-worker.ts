/**
 * Ava's natural voice, in a worker thread of Ava Brain (docs/desktop-voice.md, V4): Kokoro-82M on onnxruntime-node,
 * through transformers.js, the extension's own way of running it (src/offscreen/tts-local/tts.worker.ts) on native
 * code instead of WebAssembly. Text becomes phonemes with eSpeak NG (the `phonemizer` package), then token ids, then
 * speech at 24 kHz. It reads only the files Ava Brain checked; transformers.js never fetches anything itself.
 *
 * It is a thread of its own because the model keeps a core busy for a second or two per sentence, and because the
 * phoneme library sets process-wide handlers for uncaught errors, which here are only this thread's.
 */
import { parentPort, workerData } from 'node:worker_threads';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { kokoroPhonemes, styleRow } from '@voice-text';
import type { KokoroRequest, KokoroResult } from './kokoro-protocol';

const STYLE_DIM = 256;
const MAX_STYLE_ROW = 509;
const dir = (workerData as { dir: string }).dir;

type Tensorish = { data: ArrayLike<number> | BigInt64Array };
interface Loaded {
  run: (inputs: Record<string, unknown>) => Promise<Record<string, Tensorish>>;
  tokenize: (phonemes: string) => number[];
  Tensor: new (type: string, data: unknown, dims: number[]) => unknown;
  phonemize: (text: string, language: string) => Promise<string[]>;
}

let loaded: Promise<Loaded> | null = null;
const voices = new Map<string, Promise<Float32Array>>();

async function load(): Promise<Loaded> {
  const { env, AutoTokenizer, StyleTextToSpeech2Model, Tensor } = await import('@huggingface/transformers');
  env.allowRemoteModels = false;
  env.allowLocalModels = true;
  env.localModelPath = `${dir}/`;
  env.useBrowserCache = false;
  const model = await StyleTextToSpeech2Model.from_pretrained('kokoro', { dtype: 'fp32', device: 'cpu' });
  const tokenizer = await AutoTokenizer.from_pretrained('kokoro');
  const { phonemize } = await import('phonemizer');
  return {
    run: inputs => (model as unknown as Loaded['run'])(inputs),
    tokenize: phonemes => {
      const { input_ids } = tokenizer(phonemes, { truncation: true }) as { input_ids: { data: BigInt64Array } };
      return Array.from(input_ids.data, Number);
    },
    Tensor: Tensor as unknown as Loaded['Tensor'],
    phonemize,
  };
}

function voice(name: string): Promise<Float32Array> {
  let table = voices.get(name);
  if (!table) {
    table = readFile(join(dir, 'kokoro', 'voices', `${name}.bin`)).then(
      bytes => new Float32Array(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength)),
    );
    voices.set(name, table);
    table.catch(() => voices.delete(name));
  }
  return table;
}

async function speak(request: KokoroRequest): Promise<Float32Array> {
  loaded ??= load();
  loaded.catch(() => (loaded = null));
  const kit = await loaded;
  // American voices read American English, British voices British English
  const language = request.voice.startsWith('b') ? 'en' : 'en-us';
  const phonemes = kokoroPhonemes((await kit.phonemize(request.text, language)).join(' '));
  const ids = kit.tokenize(phonemes);
  const style = styleRow(await voice(request.voice), STYLE_DIM, Math.min(Math.max(ids.length - 2, 0), MAX_STYLE_ROW));
  const outputs = await kit.run({
    input_ids: new kit.Tensor('int64', BigInt64Array.from(ids, BigInt), [1, ids.length]),
    style: new kit.Tensor('float32', style, [1, STYLE_DIM]),
    speed: new kit.Tensor('float32', new Float32Array([request.speed]), [1]),
  });
  const waveform = outputs.waveform ?? Object.values(outputs)[0];
  return new Float32Array(waveform.data as ArrayLike<number>);
}

parentPort?.on('message', (request: KokoroRequest) => {
  speak(request).then(
    samples =>
      parentPort?.postMessage({ id: request.id, samples } satisfies KokoroResult, [samples.buffer as ArrayBuffer]),
    (error: unknown) =>
      parentPort?.postMessage({
        id: request.id,
        error: error instanceof Error ? error.message.slice(0, 300) : 'The voice did not speak.',
      } satisfies KokoroResult),
  );
});

import { Worker } from 'node:worker_threads';
import { splitSentences, trimSilence } from '@voice-text';
import type { KokoroVoice } from '@protocol';
import { fail } from '../errors';
import type { ListenModels } from './models';
import type { KokoroRequest, KokoroResult } from './kokoro-protocol';
import type { VoiceLine } from '../diagnostics/voice-trace';

/**
 * Ava's natural voice on this Mac (docs/desktop-voice.md, V4): Kokoro in a worker thread (kokoro-worker.ts), one
 * request at a time. The app asks for a sentence, gets a WAV file back and plays it in its window, where the echo
 * canceller hears it (docs/desktop-voice.md, "Her voice is never his").
 */

export const SAMPLE_RATE = 24_000;
// A sentence takes a second or two; the first one also loads the model. A stuck thread is not waited on for ever
const RENDER_TIMEOUT_MS = 30_000;
const RENDER_TIMEOUT_MESSAGE = 'The voice took too long.';
// The model holds about 650 MB while loaded: let go after ten quiet minutes; loading it again takes half a second
const IDLE_MS = 10 * 60_000;

/** What renders one piece of text to samples; the real one is the worker thread, tests give their own. */
export type Render = (request: Omit<KokoroRequest, 'id'>) => Promise<Float32Array>;

export interface SpeechDeps {
  models: Pick<ListenModels, 'isInstalled' | 'dir'>;
  render?: Render;
  // The voice trace (#192): sizes and times of each sentence made, never its words
  trace?: (line: VoiceLine) => void;
}

/** The voice thread: started on first use, started again if it ever stops. */
export class KokoroThread {
  private worker: Worker | null = null;
  private next = 1;
  private idle: ReturnType<typeof setTimeout> | null = null;
  private readonly waiting = new Map<
    number,
    { resolve: (samples: Float32Array) => void; reject: (error: Error) => void }
  >();

  constructor(
    private readonly dir: string,
    private readonly script: URL = new URL('./kokoro-worker.mjs', import.meta.url),
  ) {}

  private start(): Worker {
    if (this.worker) return this.worker;
    const worker = new Worker(this.script, { workerData: { dir: this.dir } });
    worker.on('message', (result: KokoroResult) => {
      const waiter = this.waiting.get(result.id);
      if (!waiter) return;
      this.waiting.delete(result.id);
      if ('error' in result) waiter.reject(new Error(result.error));
      else waiter.resolve(result.samples);
    });
    const gone = (error: Error) => {
      if (this.worker !== worker) return;
      this.worker = null;
      for (const waiter of this.waiting.values()) waiter.reject(error);
      this.waiting.clear();
    };
    worker.on('error', gone);
    worker.on('exit', () => gone(new Error('The voice stopped.')));
    // Ava Brain does not wait for the voice thread to quit
    worker.unref();
    this.worker = worker;
    return worker;
  }

  private rest(): void {
    if (this.idle) clearTimeout(this.idle);
    this.idle = setTimeout(() => {
      if (this.waiting.size === 0) void this.stop();
    }, IDLE_MS);
    this.idle.unref?.();
  }

  render: Render = request =>
    new Promise<Float32Array>((resolve, reject) => {
      const id = this.next++;
      const timer = setTimeout(() => {
        this.waiting.delete(id);
        reject(new Error(RENDER_TIMEOUT_MESSAGE));
        // A stuck model is let go; the next sentence starts a fresh thread
        void this.worker?.terminate();
        this.worker = null;
      }, RENDER_TIMEOUT_MS);
      this.waiting.set(id, {
        resolve: samples => {
          clearTimeout(timer);
          resolve(samples);
        },
        reject: error => {
          clearTimeout(timer);
          reject(error);
        },
      });
      this.start().postMessage({ id, ...request } satisfies KokoroRequest);
    }).finally(() => this.rest());

  async stop(): Promise<void> {
    const worker = this.worker;
    this.worker = null;
    await worker?.terminate();
  }
}

// The window sends a sentence at a time, already cut where it should be: a longer text (a sample, a test) is cut here
const CHUNK_CHARS = 220;
// A dot inside a word or number ("3.5", "v1.2", "example.com") is not the end of a sentence
const INNER_DOT = '\u2024';

/** The text in pieces the model reads well: as it came when short, else sentences, never cut at "3.5". */
export function speechPieces(text: string): string[] {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (!/[\p{L}\p{N}]/u.test(clean)) return [];
  if (clean.length <= CHUNK_CHARS) return [clean];
  return splitSentences(clean.replace(/(?<=\w)\.(?=\w)/g, INNER_DOT), CHUNK_CHARS, CHUNK_CHARS).map(piece =>
    piece.replaceAll(INNER_DOT, '.'),
  );
}

export class Speech {
  private queue: Promise<unknown> = Promise.resolve();
  private thread: KokoroThread | null = null;
  // Requests that arrived before this (ms) and are not made yet are dropped: he stopped her
  private cancelledBefore = 0;

  constructor(private readonly deps: SpeechDeps) {}

  private get render(): Render {
    if (this.deps.render) return this.deps.render;
    this.thread ??= new KokoroThread(this.deps.models.dir);
    return this.thread.render;
  }

  /** The words in her voice, as a WAV file (16-bit, 24 kHz, mono). */
  async speak(text: string, voice: KokoroVoice, speed: number, arrived = Date.now()): Promise<Buffer> {
    if (!(await this.deps.models.isInstalled('kokoro'))) {
      fail('not_found', 'Ava’s natural voice is not on this Mac yet. Download it in Settings › Voice.');
    }
    const pieces = speechPieces(text);
    if (!pieces.length) fail('invalid', 'Nothing to say.');
    const run = this.queue.then(async () => {
      if (arrived < this.cancelledBefore) fail('cancelled', 'She was stopped before this sentence.');
      const parts: Float32Array[] = [];
      for (const piece of pieces) {
        const began = Date.now();
        let samples: Float32Array;
        try {
          samples = await this.render({ text: piece, voice, speed });
        } catch (error) {
          const timedOut = (error as Error).message === RENDER_TIMEOUT_MESSAGE;
          this.trace(piece, began, 0, timedOut ? 'timeout' : 'failed');
          throw error;
        }
        // A model can give silence as NaN for some inputs (seen with its half-precision file): never played as noise
        if (!samples.length || samples.some(Number.isNaN)) {
          this.trace(piece, began, 0, 'failed');
          fail('unavailable', 'The voice could not say that sentence.');
        }
        this.trace(piece, began, (samples.length / SAMPLE_RATE) * 1000, 'done');
        parts.push(trimSilence(samples, SAMPLE_RATE));
      }
      return wav(parts);
    });
    this.queue = run.catch(() => undefined);
    return run;
  }

  // The length of the piece and the times, never the piece
  private trace(piece: string, began: number, audioMs: number, outcome: VoiceLine['outcome']): void {
    this.deps.trace?.({ at: began, chars: piece.length, workMs: Date.now() - began, audioMs, outcome });
  }

  /** He stopped her: sentences asked for before `before` and still waiting are not made. */
  cancel(before: number): void {
    this.cancelledBefore = Math.max(this.cancelledBefore, before);
  }

  /** Loads the model once, so his first answer is not the slow one. Never throws. */
  async warm(): Promise<void> {
    if (!(await this.deps.models.isInstalled('kokoro'))) return;
    await this.speak('Hello.', 'af_heart', 1).catch(() => undefined);
  }

  async stop(): Promise<void> {
    await this.thread?.stop();
  }
}

/** Samples (−1…1) as one 16-bit mono WAV file, with a short breath between pieces. */
export function wav(parts: readonly Float32Array[], sampleRate = SAMPLE_RATE): Buffer {
  const gap = Math.round(sampleRate * 0.12);
  const length = parts.reduce((sum, part) => sum + part.length, 0) + gap * Math.max(0, parts.length - 1);
  const out = Buffer.alloc(44 + length * 2);
  out.write('RIFF', 0);
  out.writeUInt32LE(36 + length * 2, 4);
  out.write('WAVEfmt ', 8);
  out.writeUInt32LE(16, 16);
  out.writeUInt16LE(1, 20);
  out.writeUInt16LE(1, 22);
  out.writeUInt32LE(sampleRate, 24);
  out.writeUInt32LE(sampleRate * 2, 28);
  out.writeUInt16LE(2, 32);
  out.writeUInt16LE(16, 34);
  out.write('data', 36);
  out.writeUInt32LE(length * 2, 40);
  let at = 44;
  parts.forEach((part, index) => {
    if (index) at += gap * 2;
    for (const sample of part) {
      out.writeInt16LE(Math.round(Math.max(-1, Math.min(1, sample)) * 32767), at);
      at += 2;
    }
  });
  return out;
}

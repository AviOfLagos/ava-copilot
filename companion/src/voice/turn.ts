import { join } from 'node:path';
import { fail } from '../errors';
import { SMART_TURN_FILE } from './catalog';
import type { ListenModels } from './models';

/**
 * Whether he finished what he was saying (docs/desktop-voice.md, V6, issue #35): Pipecat's Smart Turn v3.2, which hears
 * it from the sound of his voice (falling pitch, a trailing "and…"), not from the words. When he pauses, the app asks
 * here: a finished sentence is answered at once, an unfinished one is given longer than his usual pause.
 * About 60 ms on one core.
 */

export const TURN_RATE = 16_000;
const WINDOW = 8 * TURN_RATE;

type Score = (features: Float32Array) => Promise<number>;

export interface TurnDeps {
  models: Pick<ListenModels, 'isInstalled' | 'dir'>;
  // Tests give their own; the real one loads onnxruntime-node and Whisper's feature extractor on first use
  load?: (file: string) => Promise<Score>;
}

async function loadSmartTurn(file: string): Promise<Score> {
  const ort = await import('onnxruntime-node');
  const { WhisperFeatureExtractor } = await import('@huggingface/transformers');
  // Smart Turn reads Whisper's 80-band log-mel features of an 8-second window
  const features = new WhisperFeatureExtractor({
    feature_size: 80,
    sampling_rate: TURN_RATE,
    hop_length: 160,
    chunk_length: 8,
    n_fft: 400,
    n_samples: WINDOW,
    nb_max_frames: 800,
    padding_value: 0,
  });
  const session = await ort.InferenceSession.create(file, {
    intraOpNumThreads: 1,
    interOpNumThreads: 1,
    executionMode: 'sequential',
    graphOptimizationLevel: 'all',
  });
  return async window => {
    const { input_features } = (await features(window)) as { input_features: { data: Float32Array } };
    const out = await session.run({ input_features: new ort.Tensor('float32', input_features.data, [1, 80, 800]) });
    return Number((out[session.outputNames[0]].data as Float32Array)[0]);
  };
}

/**
 * The model's window: the last 8 seconds, zeros before when shorter (as Smart Turn was trained), then scaled to zero
 * mean and unit variance over the whole window.
 */
export function turnWindow(samples: Float32Array): Float32Array {
  const padded = new Float32Array(WINDOW);
  if (samples.length >= WINDOW) padded.set(samples.subarray(samples.length - WINDOW));
  else padded.set(samples, WINDOW - samples.length);
  let mean = 0;
  for (const sample of padded) mean += sample;
  mean /= WINDOW;
  let variance = 0;
  for (const sample of padded) variance += (sample - mean) ** 2;
  const scale = Math.sqrt(variance / WINDOW + 1e-7);
  for (let i = 0; i < WINDOW; i++) padded[i] = (padded[i] - mean) / scale;
  return padded;
}

export class TurnDetector {
  private score: Promise<Score> | null = null;

  constructor(private readonly deps: TurnDeps) {}

  /** How sure it is he finished (0 to 1), from 16 kHz samples of what he said up to his pause. */
  async complete(samples: Float32Array): Promise<number> {
    if (!(await this.deps.models.isInstalled('smart-turn'))) {
      fail('not_found', 'The end-of-turn model is not on this Mac yet. Download it in Settings › Voice.');
    }
    if (samples.length === 0) return 0;
    this.score ??= (this.deps.load ?? loadSmartTurn)(join(this.deps.models.dir, 'smart-turn', SMART_TURN_FILE));
    this.score.catch(() => (this.score = null));
    const value = await (await this.score)(turnWindow(samples));
    return Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : 0.5;
  }
}

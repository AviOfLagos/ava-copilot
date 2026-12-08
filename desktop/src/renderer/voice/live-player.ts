import { LIVE_OUTPUT_RATE } from '../../shared/live';
import { chosenDevice } from './devices';

/**
 * Her live voice (V7): 16-bit PCM pieces at 24 kHz from Gemini Live, played back to back in the window, on the
 * speaker he chose. Played here (not in the main process) so Chromium's echo canceller hears it and takes it out of
 * the microphone. `flush` stops her at once when he talks over her.
 */

/** base64 16-bit little-endian PCM to float samples. */
export function pcm16ToFloat(base64: string): Float32Array {
  const binary = atob(base64);
  const count = binary.length >> 1;
  const out = new Float32Array(count);
  for (let i = 0; i < count; i++) {
    const value = binary.charCodeAt(i * 2) | (binary.charCodeAt(i * 2 + 1) << 8);
    out[i] = (value >= 0x8000 ? value - 0x10000 : value) / 0x8000;
  }
  return out;
}

export interface LiveAudioContext {
  readonly currentTime: number;
  readonly destination: AudioNode;
  createBuffer(channels: number, length: number, rate: number): AudioBuffer;
  createBufferSource(): AudioBufferSourceNode;
  close(): Promise<void>;
  setSinkId?: (id: string) => Promise<void>;
}

export class LivePlayer {
  private context: LiveAudioContext | null = null;
  private sources = new Set<AudioBufferSourceNode>();
  // When the queued voice ends, on the context's clock
  private until = 0;
  private sink: string | null = null;

  constructor(
    private readonly makeContext: () => LiveAudioContext = () =>
      new AudioContext({ sampleRate: LIVE_OUTPUT_RATE }) as unknown as LiveAudioContext,
    private readonly speaker: () => string | null = () => chosenDevice('audiooutput'),
  ) {}

  private ready(): LiveAudioContext {
    if (!this.context) this.context = this.makeContext();
    const want = this.speaker() ?? '';
    if (want !== this.sink && this.context.setSinkId) {
      this.sink = want;
      void this.context.setSinkId(want).catch(() => void this.context?.setSinkId?.('').catch(() => undefined));
    }
    return this.context;
  }

  /** Queues one piece of her voice right after the last. */
  play(base64: string): void {
    const samples = pcm16ToFloat(base64);
    if (!samples.length) return;
    const context = this.ready();
    const buffer = context.createBuffer(1, samples.length, LIVE_OUTPUT_RATE);
    buffer.getChannelData(0).set(samples);
    const source = context.createBufferSource();
    source.buffer = buffer;
    source.connect(context.destination);
    // A small lead on the first piece, so the start is not clipped
    const at = Math.max(context.currentTime + 0.04, this.until);
    source.start(at);
    this.until = at + buffer.duration;
    this.sources.add(source);
    source.onended = () => this.sources.delete(source);
  }

  /** Whether her voice is still coming out. */
  get playing(): boolean {
    return Boolean(this.context) && this.context!.currentTime < this.until;
  }

  /** Seconds of her voice still queued. */
  get remaining(): number {
    return this.context ? Math.max(0, this.until - this.context.currentTime) : 0;
  }

  /** He talked over her: what is queued stops now. */
  flush(): void {
    for (const source of this.sources) {
      try {
        source.stop();
      } catch {
        // not started yet
      }
    }
    this.sources.clear();
    this.until = 0;
  }

  close(): void {
    this.flush();
    void this.context?.close().catch(() => undefined);
    this.context = null;
    this.sink = null;
  }
}

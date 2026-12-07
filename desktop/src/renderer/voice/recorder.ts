import { openMic } from './devices';

/**
 * The microphone in the window (docs/desktop-voice.md, V2): records one thing he says, then turns it into what the
 * speech model reads, 16 kHz mono samples. Nothing is kept: the samples go to Ava Brain on this Mac and are dropped.
 */

export const LISTEN_RATE = 16_000;
// One thing said, not a dictation session: it stops by itself just before Ava Brain's minute
export const LISTEN_MAX_MS = 59_000;
// What Ava Brain takes at most: a late timer's extra second is cut, not the whole recording refused
export const LISTEN_MAX_SAMPLES = 16_000 * 60;

/** The channels averaged into one. */
export function mixDown(channels: Float32Array[]): Float32Array {
  if (channels.length === 1) return channels[0];
  const length = Math.min(...channels.map(channel => channel.length));
  const out = new Float32Array(length);
  for (const channel of channels) {
    for (let i = 0; i < length; i++) out[i] += channel[i] / channels.length;
  }
  return out;
}

/** A recording, decoded at 16 kHz (the context resamples it) and mixed to one channel. */
export async function samplesOf(recording: Blob): Promise<Float32Array> {
  const context = new AudioContext({ sampleRate: LISTEN_RATE });
  try {
    const buffer = await context.decodeAudioData(await recording.arrayBuffer());
    const channels = Array.from({ length: buffer.numberOfChannels }, (_, i) => buffer.getChannelData(i));
    return mixDown(channels);
  } finally {
    void context.close();
  }
}

export class MicRecorder {
  private recorder: MediaRecorder | null = null;
  private stream: MediaStream | null = null;
  private chunks: Blob[] = [];
  private timer: ReturnType<typeof setTimeout> | null = null;
  // A start waiting on the microphone (macOS may be asking him): a second click starts nothing
  private starting = false;
  // Bumped by cancel: a start that finishes after it lets go of its microphone at once
  private generation = 0;
  private pendingStop: ((recording: Blob) => void) | null = null;

  constructor(private readonly onLimit: () => void) {}

  get recording(): boolean {
    return this.recorder?.state === 'recording';
  }

  /** Asks macOS for the microphone the first time (the window allows only that, only for this page). */
  async start(): Promise<boolean> {
    if (this.starting || this.recording) return false;
    this.starting = true;
    const generation = ++this.generation;
    let stream: MediaStream;
    try {
      this.release();
      stream = await openMic();
    } finally {
      this.starting = false;
    }
    if (generation !== this.generation) {
      stream.getTracks().forEach(track => track.stop());
      return false;
    }
    this.stream = stream;
    this.chunks = [];
    this.recorder = new MediaRecorder(this.stream);
    this.recorder.ondataavailable = event => {
      if (event.data.size > 0) this.chunks.push(event.data);
    };
    this.recorder.start();
    this.timer = setTimeout(this.onLimit, LISTEN_MAX_MS);
    return true;
  }

  /** What he said, once the recorder has handed over its last piece. */
  stop(): Promise<Blob> {
    const recorder = this.recorder;
    if (!recorder || recorder.state === 'inactive') {
      this.release();
      return Promise.resolve(new Blob([]));
    }
    return new Promise(resolve => {
      this.pendingStop = resolve;
      recorder.onstop = () => {
        const blob = new Blob(this.chunks, { type: recorder.mimeType });
        this.pendingStop = null;
        this.release();
        resolve(blob);
      };
      recorder.stop();
    });
  }

  /** Drops the recording and lets go of the microphone (macOS's orange dot goes). */
  cancel(): void {
    this.generation++;
    // A stop already under way ends with nothing, so whoever waits on it is not left waiting
    this.pendingStop?.(new Blob([]));
    this.pendingStop = null;
    if (this.recorder && this.recorder.state !== 'inactive') {
      this.recorder.onstop = null;
      this.recorder.stop();
    }
    this.release();
  }

  private release(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.stream?.getTracks().forEach(track => track.stop());
    this.stream = null;
    this.recorder = null;
    this.chunks = [];
  }
}

/**
 * The microphone as a stream of 16 kHz frames, for talking with Ava (V3). Nothing is kept here: each frame goes to the
 * speech gate, and only what he says is sent on to be written down.
 */
export class LiveMic {
  private stream: MediaStream | null = null;
  private context: AudioContext | null = null;
  private processor: ScriptProcessorNode | null = null;
  // Bumped by stop: a microphone that opens after it is let go at once
  private generation = 0;

  async start(onFrame: (samples: Float32Array) => void): Promise<void> {
    this.stop();
    const generation = this.generation;
    const stream = await openMic();
    if (generation !== this.generation) {
      stream.getTracks().forEach(track => track.stop());
      return;
    }
    this.stream = stream;
    // The context resamples the microphone to what the speech model reads
    const context = new AudioContext({ sampleRate: LISTEN_RATE });
    const source = context.createMediaStreamSource(stream);
    // An AudioWorklet would need a module the window's CSP does not serve from file://; this node is enough here
    const processor = context.createScriptProcessor(2048, 1, 1);
    processor.onaudioprocess = event => onFrame(new Float32Array(event.inputBuffer.getChannelData(0)));
    source.connect(processor);
    // Chromium only runs the node when it is connected; it writes nothing, so nothing is heard
    processor.connect(context.destination);
    this.context = context;
    this.processor = processor;
  }

  stop(): void {
    this.generation++;
    if (this.processor) this.processor.onaudioprocess = null;
    this.processor?.disconnect();
    this.processor = null;
    void this.context?.close().catch(() => undefined);
    this.context = null;
    this.stream?.getTracks().forEach(track => track.stop());
    this.stream = null;
  }
}

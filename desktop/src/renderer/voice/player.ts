import { chosenDevice } from './devices';
import { speechChunks } from './speakable';
import { IDLE } from './speaker';
import type { SpeakOptions, SpeakerState } from './speaker';

/**
 * Ava's voice played by the window itself (docs/desktop-voice.md, "Her voice is never his"). The Mac's own voices
 * render each sentence to sound in the main process (src/main/say.ts), and it plays here through Web Audio, so the
 * echo canceller on the microphone has her voice as its reference and takes it out, and the hands-free loop knows how
 * loud she is playing at every moment. Sentences are rendered two ahead while one plays, so there is no gap.
 * Same controls as the system-voice Speaker: pause, resume, skip, stop.
 */

export interface Clip {
  readonly duration: number;
}

export interface AudioOut {
  decode(bytes: Uint8Array): Promise<Clip>;
  // Plays in place of anything playing; onEnded when it played to its end (not when stopped)
  play(clip: Clip, onEnded: () => void): void;
  stop(): void;
  pause(): void;
  resume(): void;
  // How loud it is playing now (RMS, 0 when silent or paused)
  level(): number;
  close?(): void;
}

// Words to sound: the Mac voice he chose (by name), his language, his rate
export type Render = (text: string, voice: string | null, lang: string, rate: number) => Promise<Uint8Array>;

// How many sentences are rendered ahead of the one playing
const AHEAD = 2;
// What she said is kept this long, for the hands-free loop to know her words when they come back
const SPOKEN_KEEP_MS = 60_000;

export class AudioSpeaker {
  private state: SpeakerState = IDLE;
  private chunks: string[] = [];
  private options: SpeakOptions | null = null;
  private clips = new Map<number, Promise<Clip>>();
  // Each line's number: a render or an end from a line that was stopped is not the current one's
  private ticket = 0;
  // A clip that came in while paused, played on resume
  private waiting: Clip | null = null;
  private spoken: { text: string; at: number }[] = [];
  // A line that could not be rendered while paused: handed to the system voice on resume, not over him
  private failed: { lineId: string; rest: string } | null = null;
  private readonly listeners = new Set<(state: SpeakerState) => void>();

  constructor(
    private readonly render: Render,
    private readonly out: AudioOut,
    // The Mac voice could not render a line: the rest of it is handed over (to the system voice)
    private readonly onFail: (lineId: string, rest: string) => void,
    private readonly now: () => number = Date.now,
  ) {}

  get current(): SpeakerState {
    return this.state;
  }

  subscribe(listener: (state: SpeakerState) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** How loud her voice is playing now, for the hands-free loop's echo guard. */
  level(): number {
    return this.state.status === 'speaking' ? this.out.level() : 0;
  }

  /** The sentences she started in the last `withinMs`, oldest first. */
  spokenWithin(withinMs: number): string[] {
    const since = this.now() - withinMs;
    return this.spoken.filter(entry => entry.at >= since).map(entry => entry.text);
  }

  speak(lineId: string, text: string, options: SpeakOptions): void {
    this.halt();
    this.chunks = speechChunks(text);
    this.options = options;
    if (!this.chunks.length) return this.set(IDLE);
    this.set({ status: 'speaking', lineId, index: 0, total: this.chunks.length });
    void this.playAt(0);
  }

  pause(): void {
    if (this.state.status !== 'speaking') return;
    this.out.pause();
    this.set({ ...this.state, status: 'paused' });
  }

  resume(): void {
    if (this.state.status !== 'paused') return;
    const failed = this.failed;
    if (failed) {
      this.halt();
      this.set(IDLE);
      this.onFail(failed.lineId, failed.rest);
      return;
    }
    this.set({ ...this.state, status: 'speaking' });
    const waiting = this.waiting;
    this.waiting = null;
    if (waiting) this.start(waiting, this.ticket);
    else this.out.resume();
  }

  skip(): void {
    if (this.state.status === 'idle') return;
    this.ticket += 1;
    this.waiting = null;
    this.failed = null;
    this.out.stop();
    this.out.resume();
    this.advance();
  }

  stop(): void {
    if (this.state.status === 'idle') return;
    this.halt();
    this.set(IDLE);
  }

  private halt(): void {
    this.ticket += 1;
    this.clips.clear();
    this.waiting = null;
    this.failed = null;
    this.out.stop();
    this.out.resume();
  }

  private clip(index: number): Promise<Clip> {
    let clip = this.clips.get(index);
    if (!clip) {
      const { voice, lang, rate, engineVoice } = this.options!;
      clip = this.render(
        this.chunks[index],
        engineVoice !== undefined ? engineVoice : (voice?.name ?? null),
        lang,
        rate,
      ).then(bytes => this.out.decode(bytes));
      // A failure is handled where the clip is played, not as an unhandled rejection while it waits its turn
      clip.catch(() => undefined);
      this.clips.set(index, clip);
    }
    return clip;
  }

  private async playAt(index: number): Promise<void> {
    const mine = this.ticket;
    for (let ahead = index; ahead < Math.min(this.chunks.length, index + 1 + AHEAD); ahead++) void this.clip(ahead);
    let clip: Clip;
    try {
      clip = await this.clip(index);
    } catch {
      if (mine !== this.ticket) return;
      const lineId = this.state.lineId!;
      const rest = this.chunks.slice(index).join(' ');
      if (this.state.status === 'paused') {
        this.failed = { lineId, rest };
        return;
      }
      this.halt();
      this.set(IDLE);
      this.onFail(lineId, rest);
      return;
    }
    if (mine !== this.ticket) return;
    this.clips.delete(index);
    if (this.state.status === 'paused') {
      this.waiting = clip;
      return;
    }
    this.start(clip, mine);
  }

  private start(clip: Clip, mine: number): void {
    this.spoken.push({ text: this.chunks[this.state.index], at: this.now() });
    const since = this.now() - SPOKEN_KEEP_MS;
    this.spoken = this.spoken.filter(entry => entry.at >= since);
    this.out.play(clip, () => {
      if (mine === this.ticket) this.advance();
    });
  }

  private advance(): void {
    const index = this.state.index + 1;
    if (index >= this.chunks.length) {
      this.ticket += 1;
      return this.set(IDLE);
    }
    this.set({ ...this.state, status: 'speaking', index });
    void this.playAt(index);
  }

  /** Stops and lets go of the speakers (the chat closed). */
  dispose(): void {
    this.stop();
    this.out.close?.();
  }

  private set(state: SpeakerState): void {
    this.state = state;
    for (const listener of this.listeners) listener(state);
  }
}

/** The window's speakers, through Web Audio: what plays here is what the echo canceller hears. */
export class WebAudioOut implements AudioOut {
  private context: AudioContext | null = null;
  private analyser: AnalyserNode | null = null;
  private source: AudioBufferSourceNode | null = null;
  // About 170 ms at 48 kHz: one microphone frame of her voice, not a gap between two words
  private readonly samples = new Float32Array(8192);
  // The speaker it plays on ('' the Mac's default)
  private sink = '';
  // Each routing's number: a late failure of an older choice does not undo a newer one
  private routing = 0;

  constructor(private readonly speaker: () => string | null = () => chosenDevice('audiooutput')) {}

  /** Plays on the speaker he chose; the Mac's default when it is unplugged. */
  private route(context: AudioContext): void {
    const want = this.speaker() ?? '';
    // Chromium has it (Electron's window); TypeScript's DOM types do not yet
    const sinkable = context as AudioContext & { setSinkId?: (id: string) => Promise<void> };
    if (want === this.sink || !sinkable.setSinkId) return;
    this.sink = want;
    const mine = ++this.routing;
    sinkable.setSinkId(want).catch(() => {
      if (mine !== this.routing) return;
      this.sink = '';
      void sinkable.setSinkId?.('').catch(() => undefined);
    });
  }

  private ready(): { context: AudioContext; analyser: AnalyserNode } {
    if (!this.context || !this.analyser) {
      this.context = new AudioContext();
      this.analyser = this.context.createAnalyser();
      this.analyser.fftSize = this.samples.length;
      this.analyser.connect(this.context.destination);
    }
    return { context: this.context, analyser: this.analyser };
  }

  async decode(bytes: Uint8Array): Promise<Clip> {
    const { context } = this.ready();
    // decodeAudioData takes the buffer over: it gets its own copy
    return context.decodeAudioData(bytes.slice().buffer);
  }

  play(clip: Clip, onEnded: () => void): void {
    const { context, analyser } = this.ready();
    this.route(context);
    this.stop();
    const source = context.createBufferSource();
    source.buffer = clip as AudioBuffer;
    source.connect(analyser);
    source.onended = () => {
      if (this.source !== source) return;
      this.source = null;
      onEnded();
    };
    this.source = source;
    void context.resume();
    source.start();
  }

  stop(): void {
    const source = this.source;
    this.source = null;
    if (!source) return;
    source.onended = null;
    try {
      source.stop();
    } catch {
      // Never started, or already ended
    }
    source.disconnect();
  }

  pause(): void {
    void this.context?.suspend();
  }

  resume(): void {
    // Not only when 'suspended': a suspend still on its way reads 'running', and calls are applied in order
    void this.context?.resume();
  }

  close(): void {
    this.stop();
    void this.context?.close().catch(() => undefined);
    this.context = null;
    this.analyser = null;
    this.sink = '';
  }

  level(): number {
    if (!this.analyser || !this.source || this.context?.state !== 'running') return 0;
    this.analyser.getFloatTimeDomainData(this.samples);
    let sum = 0;
    for (const sample of this.samples) sum += sample * sample;
    return Math.sqrt(sum / this.samples.length);
  }
}

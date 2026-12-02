import { level, SpeechGate } from '@voice-gate';

/**
 * Talking with Ava (docs/desktop-voice.md, V3): he speaks, the end of what he said is found by the extension's speech
 * gate, the words are written down on this Mac (V2) and sent, Ava's answer is read aloud (V1), and then it listens
 * again. Talking over Ava stops her: while she speaks the gate asks for a louder voice, held a moment, so her own
 * voice from the speakers does not count as his. Plain code: the microphone, the chat and the voice are given to it.
 */

export type TalkPhase = 'off' | 'listening' | 'hearing' | 'writing' | 'waiting' | 'speaking';

export const TALK_RATE = 16_000;
// A pause this long ends what he said
const END_OF_TURN_MS = 1000;
// Less voice than this (loud audio only, not the pauses around it) is a cough or a knock, not words
const MIN_SPEECH_MS = 300;
// Ava Brain writes down a minute at most
const MAX_SPEECH_MS = 59_000;
// After the answer came, how long to wait for her to start reading it before listening again (an error is not read)
const READ_START_MS = 2000;

export interface TalkDeps {
  // The words in the samples, '' when none were heard; throws with a plain message when it could not be done
  transcribe: (samples: Float32Array) => Promise<string>;
  send: (text: string) => void;
  stopSpeaking: () => void;
  onPhase: (phase: TalkPhase) => void;
  onError: (message: string) => void;
  later: (run: () => void, ms: number) => void;
}

export class TalkLoop {
  private phase: TalkPhase = 'off';
  private readonly gate = new SpeechGate({
    sampleRate: TALK_RATE,
    hangoverMs: END_OF_TURN_MS,
    // Over her voice: louder and longer than the gate's usual, since the Mac's voice is not echo-cancelled
    playbackLevel: 0.05,
    playbackHoldMs: 450,
  });
  private heard: Float32Array[] = [];
  private heardSize = 0;
  // How much of what was heard was loud: his voice, not the lead-in or the pause after it
  private voiced = 0;
  // Bumped by stop: a transcription that ends after it is dropped
  private run = 0;

  constructor(private readonly deps: TalkDeps) {}

  get current(): TalkPhase {
    return this.phase;
  }

  start(): void {
    if (this.phase !== 'off') return;
    this.run++;
    this.listen();
  }

  stop(): void {
    if (this.phase === 'off') return;
    this.run++;
    const speaking = this.phase === 'speaking';
    this.drop();
    this.set('off');
    if (speaking) this.deps.stopSpeaking();
  }

  /**
   * 16 kHz samples from the microphone, as they come. `playing`: Ava's voice is sounding now, from the speaker itself
   * and not from the phase, so an answer read while the loop listens (one he typed, one that came late) cannot be
   * heard as his words.
   */
  frame(samples: Float32Array, playing: boolean): void {
    if (this.phase === 'off' || this.phase === 'writing' || this.phase === 'waiting') return;
    const loudNow = level(samples) > this.gate.threshold(false);
    const result = this.gate.push(samples, { playing });
    if (this.phase === 'listening' || this.phase === 'speaking') {
      if (result.send.length === 0) return;
      // He started talking. Over Ava: she stops (the phase moves first, so her stopping does not restart listening)
      this.heard = [];
      this.heardSize = 0;
      this.voiced = loudNow ? samples.length : 0;
      this.keep(result.send);
      this.set('hearing');
      if (playing) this.deps.stopSpeaking();
      return;
    }
    // Hearing him
    if (loudNow) this.voiced += samples.length;
    this.keep(result.send);
    const tooLong = this.heardSize >= (MAX_SPEECH_MS / 1000) * TALK_RATE;
    if (result.ended || tooLong) void this.finish();
  }

  /** The chat stopped working on his message: Ava's answer (or an error) is in. */
  answered(): void {
    if (this.phase !== 'waiting') return;
    const run = this.run;
    this.deps.later(() => {
      if (this.run === run && this.phase === 'waiting') this.listen();
    }, READ_START_MS);
  }

  /** Ava started reading aloud: whatever answer it is, talking over her stops her, and her end is his turn. */
  speechStarted(): void {
    if (this.phase === 'waiting' || this.phase === 'listening') this.set('speaking');
  }

  /** Ava finished (or was stopped): his turn again. */
  speechEnded(): void {
    if (this.phase === 'speaking') this.listen();
  }

  private async finish(): Promise<void> {
    const samples = concat(this.heard, this.heardSize);
    const voiced = this.voiced;
    this.drop();
    if (voiced < (MIN_SPEECH_MS / 1000) * TALK_RATE) return this.listen();
    this.set('writing');
    const run = this.run;
    let text = '';
    try {
      text = (await this.deps.transcribe(samples)).trim();
    } catch (error) {
      if (this.run !== run) return;
      this.deps.onError(error instanceof Error ? error.message : 'That could not be written down.');
      return this.listen();
    }
    if (this.run !== run) return;
    if (!text) return this.listen();
    this.set('waiting');
    this.deps.send(text);
  }

  private listen(): void {
    this.drop();
    this.set('listening');
  }

  private drop(): void {
    this.heard = [];
    this.heardSize = 0;
    this.voiced = 0;
    this.gate.reset();
  }

  private keep(chunks: Float32Array[]): void {
    for (const chunk of chunks) {
      this.heard.push(chunk);
      this.heardSize += chunk.length;
    }
  }

  private set(phase: TalkPhase): void {
    if (this.phase === phase) return;
    this.phase = phase;
    this.deps.onPhase(phase);
  }
}

function concat(chunks: Float32Array[], size: number): Float32Array {
  const out = new Float32Array(size);
  let at = 0;
  for (const chunk of chunks) {
    out.set(chunk, at);
    at += chunk.length;
  }
  return out;
}

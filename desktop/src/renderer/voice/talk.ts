import { level, SpeechGate } from '@voice-gate';
import { isBackchannel } from '@voice-intents';
import { BLIND_LEVEL, ECHO_TAIL_MS, EchoGuard, isEcho } from './echo';

/**
 * Talking with Ava (docs/desktop-voice.md, V3): he speaks, the end of what he said is found by the extension's speech
 * gate, the words are written down on this Mac (V2) and sent, Ava's answer is read aloud (V1), and then it listens
 * again. Talking over Ava pauses her; if what he said turns out to be nothing, or her own words heard back, she
 * carries on, else she stops and his words are sent (LiveKit's "false interruption"). Her own voice is kept out by
 * echo.ts. Plain code: the microphone, the chat and the voice are given to it.
 */

export type TalkPhase = 'off' | 'listening' | 'hearing' | 'writing' | 'waiting' | 'speaking';

export const TALK_RATE = 16_000;
// A pause this long ends what he said, by his "How long Ava waits for you to finish" (meeting-settings, shared with
// Chrome; there it is the live voice's patience, here the hands-free loop's)
export type TurnPatience = 'quick' | 'normal' | 'patient';
export const END_OF_TURN_MS: Record<TurnPatience, number> = { quick: 700, normal: 1000, patient: 1800 };
// Less voice than this (loud audio only, not the pauses around it) is a cough or a knock, not words
const MIN_SPEECH_MS = 300;
// Ava Brain writes down a minute at most
const MAX_SPEECH_MS = 59_000;
// After the answer came, how long to wait for her to start reading it before listening again (an error is not read)
const READ_START_MS = 2000;
// Over her voice, his must last this long before she is paused (her level known; a guess for the system voice)
const BARGE_HOLD_MS = 300;
const BLIND_HOLD_MS = 450;
// ...within this much time (his syllables, with the dips between them)
const BARGE_WINDOW_MS = 700;
// Audio kept from just before he was heard over her, so his first word is not cut
const PREROLL_MS = 400;
// Her words this recent can come back through the microphone
const SPOKEN_WINDOW_MS = 30_000;
// Semantic end of turn (docs/desktop-voice.md, V6, #35): at a pause this long the end-of-turn model is asked whether
// he finished. Finished: his turn ends there, sooner than his usual pause. Not finished: he gets longer than it
export const SHORT_PAUSE_MS = 400;
export const UNFINISHED_WAIT_MS = 2500;
// How sure the model must be that he finished; "Let me think" asks for more
const COMPLETE_AT: Record<TurnPatience, number> = { quick: 0.5, normal: 0.5, patient: 0.7 };

export interface TalkDeps {
  // The words in the samples, '' when none were heard; throws with a plain message when it could not be done
  transcribe: (samples: Float32Array) => Promise<string>;
  // How sure the end-of-turn model is that he finished (0 to 1), from what he said up to a pause; null when it cannot
  // tell (not downloaded, Ava Brain off). Missing: his pause alone ends his turn, as before
  endOfTurn?: (samples: Float32Array) => Promise<number | null>;
  send: (text: string) => void;
  stopSpeaking: () => void;
  // Talking over her pauses her until his words are known; then she resumes or stops
  // Whether she was paused (false: she had already stopped)
  pauseSpeaking?: () => boolean;
  resumeSpeaking?: () => void;
  // What she said in the last moments, newest last: words written down that are hers are dropped
  spokenRecently?: (withinMs: number) => string[];
  onPhase: (phase: TalkPhase) => void;
  onError: (message: string) => void;
  later: (run: () => void, ms: number) => void;
  now?: () => number;
}

export class TalkLoop {
  private phase: TalkPhase = 'off';
  private gate = new SpeechGate({ sampleRate: TALK_RATE, hangoverMs: END_OF_TURN_MS.normal });
  private readonly echo = new EchoGuard();
  // The last moments while her voice was audible: which frames were above her echo. Speech dips between syllables,
  // so he counts when enough of a short window was loud, not only an unbroken run
  private overHer: { loud: boolean; size: number }[] = [];
  // The last frames while she was audible, for his first word
  private preroll: Float32Array[] = [];
  // Until then her echo may still be in the room
  private tailUntil = 0;
  // He was heard over her: she is paused, and resumes if it was not him
  private interrupted = false;
  // Her voice was in the room while what is being heard was said: only then can it be her words heard back
  private overlapped = false;
  private heard: Float32Array[] = [];
  private heardSize = 0;
  // How much of what was heard was loud: his voice, not the lead-in or the pause after it
  private voiced = 0;
  // Bumped by stop: a transcription that ends after it is dropped
  private run = 0;
  private patience: TurnPatience = 'normal';
  // His pause so far (samples since his voice was last loud)
  private quiet = 0;
  // The end-of-turn model was asked about this pause; bumped when he speaks again, so a late answer is ignored
  private pause = 0;
  private asked = false;
  // The model heard him stop mid-thought: he gets longer than his usual pause
  private unfinished = false;

  constructor(private readonly deps: TalkDeps) {}

  get current(): TalkPhase {
    return this.phase;
  }

  start(patience: TurnPatience = 'normal'): void {
    if (this.phase !== 'off') return;
    this.patience = Object.hasOwn(END_OF_TURN_MS, patience) ? patience : 'normal';
    // With the end-of-turn model, this loop ends his turn itself (hear); the gate's own end is only the last stop
    const longest = this.deps.endOfTurn
      ? Math.max(END_OF_TURN_MS[this.patience], UNFINISHED_WAIT_MS)
      : END_OF_TURN_MS[this.patience];
    this.gate = new SpeechGate({ sampleRate: TALK_RATE, hangoverMs: longest });
    this.run++;
    this.echo.reset();
    this.listen();
  }

  stop(): void {
    if (this.phase === 'off') return;
    this.run++;
    const speaking = this.phase === 'speaking' || this.interrupted;
    this.drop();
    this.interrupted = false;
    this.set('off');
    if (speaking) this.deps.stopSpeaking();
  }

  /**
   * 16 kHz samples from the microphone, as they come. `playing`: Ava's voice is sounding now, from the speaker itself
   * and not from the phase, so an answer read while the loop listens (one he typed, one that came late) cannot be
   * heard as his words. `herLevel`: how loud her voice is playing now (the window plays it), null when the window
   * cannot know (the system voice, which macOS plays).
   */
  frame(samples: Float32Array, playing: boolean, herLevel: number | null = null): void {
    if (this.phase === 'off' || this.phase === 'writing' || this.phase === 'waiting') return;
    const now = this.now();
    const loudness = level(samples);
    if (playing) this.tailUntil = now + ECHO_TAIL_MS;
    const audible = playing || now < this.tailUntil;
    if (this.phase === 'hearing') {
      if (audible) this.overlapped = true;
      return this.hear(samples, loudness);
    }
    if (!audible) {
      this.overHer = [];
      this.preroll = [];
      this.echo.push(0);
      const result = this.gate.push(samples);
      if (result.send.length === 0) return;
      this.startHearing(result.send, loudness > this.gate.threshold(false) ? samples.length : 0);
      return;
    }
    // Her voice is (or was just) in the room: he counts only well above her echo, held a moment
    this.keepPreroll(samples);
    const known = herLevel !== null;
    const ref = this.echo.push(playing ? (herLevel ?? 0) : this.echo.reference);
    const bar = known ? this.echo.threshold(this.gate.threshold(false)) : Math.max(BLIND_LEVEL, this.gate.threshold());
    const loud = loudness > bar;
    const someoneElse = this.overHer.some(frame => frame.loud);
    this.overHer.push({ loud, size: samples.length });
    let size = this.overHer.reduce((sum, frame) => sum + frame.size, 0);
    while (this.overHer.length > 1 && size - this.overHer[0].size >= (BARGE_WINDOW_MS / 1000) * TALK_RATE) {
      size -= this.overHer[0].size;
      this.overHer.shift();
    }
    // Only her echo is learned from: nothing loud lately, so he is not talking
    if (!loud) {
      if (known && ref > 0 && !someoneElse) this.echo.learn(loudness, bar);
      return;
    }
    const loudSize = this.overHer.reduce((sum, frame) => sum + (frame.loud ? frame.size : 0), 0);
    if (loudSize < ((known ? BARGE_HOLD_MS : BLIND_HOLD_MS) / 1000) * TALK_RATE) return;
    // Him, over her: she pauses until his words are known
    const lead = this.preroll;
    this.preroll = [];
    this.overHer = [];
    this.gate.reset();
    this.gate.force();
    this.startHearing(lead, (BARGE_HOLD_MS / 1000) * TALK_RATE);
    this.overlapped = true;
    if (playing) {
      if (!this.deps.pauseSpeaking) this.deps.stopSpeaking();
      else this.interrupted = this.deps.pauseSpeaking();
    }
  }

  private startHearing(lead: Float32Array[], voiced: number): void {
    this.overlapped = false;
    this.heard = [];
    this.heardSize = 0;
    this.voiced = voiced;
    this.keep(lead);
    this.set('hearing');
  }

  private hear(samples: Float32Array, loudness: number): void {
    const result = this.gate.push(samples);
    if (loudness > this.gate.threshold(false)) {
      this.voiced += samples.length;
      this.quiet = 0;
      // He went on: whatever the model said about the last pause no longer counts
      if (this.asked) this.pause++;
      this.asked = false;
      this.unfinished = false;
    } else {
      this.quiet += samples.length;
    }
    this.keep(result.send);
    const tooLong = this.heardSize >= (MAX_SPEECH_MS / 1000) * TALK_RATE;
    if (result.ended || tooLong) return void this.finish();
    if (!this.deps.endOfTurn) return;
    const quietMs = (this.quiet / TALK_RATE) * 1000;
    if (!this.asked && quietMs >= SHORT_PAUSE_MS && this.voiced >= (MIN_SPEECH_MS / 1000) * TALK_RATE) {
      this.asked = true;
      this.askEndOfTurn();
    }
    const limit = this.unfinished
      ? Math.max(END_OF_TURN_MS[this.patience], UNFINISHED_WAIT_MS)
      : END_OF_TURN_MS[this.patience];
    if (quietMs >= limit) void this.finish();
  }

  private askEndOfTurn(): void {
    const run = this.run;
    const pause = this.pause;
    this.deps.endOfTurn!(concat(this.heard, this.heardSize)).then(
      complete => {
        // Stale: stopped, finished meanwhile, or he spoke again since
        if (this.run !== run || this.pause !== pause || this.phase !== 'hearing' || complete === null) return;
        if (complete >= COMPLETE_AT[this.patience]) void this.finish();
        else this.unfinished = true;
      },
      () => undefined,
    );
  }

  private keepPreroll(samples: Float32Array): void {
    this.preroll.push(samples);
    let size = this.preroll.reduce((sum, chunk) => sum + chunk.length, 0);
    while (this.preroll.length > 1 && size - this.preroll[0].length >= (PREROLL_MS / 1000) * TALK_RATE) {
      size -= this.preroll[0].length;
      this.preroll.shift();
    }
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
    // Her end is his turn; her echo may still be in the room a moment
    this.tailUntil = this.now() + ECHO_TAIL_MS;
    this.interrupted = false;
    if (this.phase === 'speaking') this.listen();
  }

  private async finish(): Promise<void> {
    const samples = concat(this.heard, this.heardSize);
    const voiced = this.voiced;
    this.drop();
    if (voiced < (MIN_SPEECH_MS / 1000) * TALK_RATE) return this.notHim();
    this.set('writing');
    const run = this.run;
    let text = '';
    try {
      text = (await this.deps.transcribe(samples)).trim();
    } catch (error) {
      if (this.run !== run) return;
      this.deps.onError(error instanceof Error ? error.message : 'That could not be written down.');
      return this.notHim();
    }
    if (this.run !== run) return;
    // Nothing, or her own words heard back (only possible when she was audible as he spoke): not his turn
    const overlapped = this.overlapped;
    this.overlapped = false;
    if (!text || (overlapped && isEcho(text, this.deps.spokenRecently?.(SPOKEN_WINDOW_MS) ?? []))) return this.notHim();
    // "Mm-hm" while she speaks is listening, not a turn: she carries on and does not answer it
    if (this.interrupted && isBackchannel(text)) return this.notHim();
    if (this.interrupted) {
      this.interrupted = false;
      this.deps.stopSpeaking();
    }
    this.set('waiting');
    this.deps.send(text);
  }

  /** What was heard was not him: she carries on if he had paused her, else it listens again. */
  private notHim(): void {
    if (this.interrupted) {
      this.interrupted = false;
      this.drop();
      this.set('speaking');
      this.deps.resumeSpeaking?.();
      return;
    }
    this.listen();
  }

  private now(): number {
    return this.deps.now?.() ?? Date.now();
  }

  private listen(): void {
    this.drop();
    this.set('listening');
  }

  private drop(): void {
    this.heard = [];
    this.heardSize = 0;
    this.voiced = 0;
    this.quiet = 0;
    this.asked = false;
    this.unfinished = false;
    this.pause++;
    this.overHer = [];
    this.preroll = [];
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

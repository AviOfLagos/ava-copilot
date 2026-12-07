import { voiceRank } from '../../shared/mac-voices';
import { speechChunks } from './speakable';

/**
 * Ava's voice in the window (docs/desktop-voice.md, V1): the Mac's own voices through `speechSynthesis`, one
 * sentence at a time, so it can be paused, skipped and stopped, as in the extension's player (#241). The synthesizer
 * is passed in, so it is tested without a window.
 */

export interface Synth {
  speak(utterance: SpeechSynthesisUtterance): void;
  cancel(): void;
  pause(): void;
  resume(): void;
}

export interface SpeakOptions {
  // 0.5 to 2, as Settings › Voice says
  rate: number;
  // BCP 47, e.g. en-GB: picks a voice for the language when none is chosen
  lang: string;
  // A chosen Mac voice; missing or gone: the language's default
  voice: SpeechSynthesisVoice | null;
  // The voice the app's own player asks for (docs/desktop-voice.md, V4): `kokoro:<voice>` for Ava's natural voice, a
  // Mac voice's name, or null for the Mac's best voice in his language. Missing: the chosen Mac voice's name
  engineVoice?: string | null;
}

export interface SpeakerState {
  status: 'idle' | 'speaking' | 'paused';
  // The chat line being read
  lineId: string | null;
  // The sentence being read, from 0, and how many there are
  index: number;
  total: number;
}

export const IDLE: SpeakerState = { status: 'idle', lineId: null, index: 0, total: 0 };

export class Speaker {
  private state: SpeakerState = IDLE;
  private chunks: string[] = [];
  private options: SpeakOptions | null = null;
  // Each utterance's number: the end of one that was cancelled or skipped is not the end of the current one
  private ticket = 0;
  // Held until it ends: Chrome drops an utterance nothing refers to, and then its end never comes
  private live: SpeechSynthesisUtterance | null = null;
  private readonly listeners = new Set<(state: SpeakerState) => void>();

  constructor(
    private readonly synth: Synth,
    private readonly utterance: (text: string) => SpeechSynthesisUtterance,
  ) {}

  get current(): SpeakerState {
    return this.state;
  }

  subscribe(listener: (state: SpeakerState) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Reads a chat line from its start, in place of anything being read. */
  speak(lineId: string, text: string, options: SpeakOptions): void {
    this.halt();
    this.chunks = speechChunks(text);
    this.options = options;
    if (!this.chunks.length) return this.set(IDLE);
    this.set({ status: 'speaking', lineId, index: 0, total: this.chunks.length });
    this.play();
  }

  pause(): void {
    if (this.state.status !== 'speaking') return;
    this.synth.pause();
    this.set({ ...this.state, status: 'paused' });
  }

  resume(): void {
    if (this.state.status !== 'paused') return;
    this.synth.resume();
    this.set({ ...this.state, status: 'speaking' });
  }

  /** On to the next sentence; past the last one, it stops. */
  skip(): void {
    if (this.state.status === 'idle') return;
    this.ticket += 1;
    // Paused, the next sentence would be queued behind the pause and never heard
    if (this.state.status === 'paused') this.synth.resume();
    this.synth.cancel();
    this.advance();
  }

  stop(): void {
    if (this.state.status === 'idle') return;
    this.halt();
    this.set(IDLE);
  }

  private halt(): void {
    this.ticket += 1;
    // A paused synthesizer keeps the pause for the next words unless resumed first
    if (this.state.status === 'paused') this.synth.resume();
    this.synth.cancel();
    this.live = null;
  }

  private advance(): void {
    const index = this.state.index + 1;
    if (index >= this.chunks.length) return this.set(IDLE);
    this.set({ ...this.state, status: 'speaking', index });
    this.play();
  }

  private play(): void {
    const mine = (this.ticket += 1);
    const options = this.options!;
    const utterance = this.utterance(this.chunks[this.state.index]);
    utterance.rate = Math.min(2, Math.max(0.5, options.rate || 1));
    utterance.lang = options.voice?.lang ?? options.lang;
    if (options.voice) utterance.voice = options.voice;
    const done = () => {
      if (mine !== this.ticket) return;
      this.live = null;
      this.advance();
    };
    utterance.onend = done;
    utterance.onerror = event => {
      // Cancelled from elsewhere (another sample, the system): she was stopped, not finished with the sentence
      const reason = (event as SpeechSynthesisErrorEvent | undefined)?.error;
      if (reason === 'canceled' || reason === 'interrupted') {
        if (mine === this.ticket) this.stop();
        return;
      }
      // A voice that fails moves on rather than leaving the player stuck
      done();
    };
    this.live = utterance;
    this.synth.speak(utterance);
  }

  private set(state: SpeakerState): void {
    this.state = state;
    for (const listener of this.listeners) listener(state);
  }
}

/** The Mac voice for a language: the one he chose when it is still there, else none (the system picks). */
export function voiceFor(
  voices: readonly SpeechSynthesisVoice[],
  chosen: string | null,
  lang: string,
): SpeechSynthesisVoice | null {
  const exact = chosen ? voices.find(voice => voice.voiceURI === chosen) : undefined;
  if (exact) return exact;
  const base = lang.split('-')[0].toLowerCase();
  // The best of them, never a joke voice by default ("Albert" comes first in the Mac's list)
  const best = (list: SpeechSynthesisVoice[]) =>
    [...list].sort((a, b) => voiceRank(a.name) - voiceRank(b.name)).find(voice => voiceRank(voice.name) < 9);
  return (
    best(voices.filter(voice => voice.lang.toLowerCase() === lang.toLowerCase() && voice.localService)) ??
    best(voices.filter(voice => voice.lang.toLowerCase().startsWith(base) && voice.localService)) ??
    null
  );
}

/** The Mac voices worth offering for a language: its own first, local ones only (nothing sent away to be spoken). */
export function voicesFor(voices: readonly SpeechSynthesisVoice[], lang: string): SpeechSynthesisVoice[] {
  const base = lang.split('-')[0].toLowerCase();
  return voices
    .filter(voice => voice.localService && voice.lang.toLowerCase().startsWith(base))
    .sort((a, b) => Number(b.lang === lang) - Number(a.lang === lang) || a.name.localeCompare(b.name));
}

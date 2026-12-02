/**
 * Her voice is never his (docs/desktop-voice.md). Three layers, each enough on its own most of the time:
 *
 * 1. The echo canceller. Her voice is played by the window itself (player.ts), so Chromium's echo canceller has it as
 *    its reference and takes it out of the microphone (getUserMedia asks for echoCancellation).
 * 2. EchoGuard, a double-talk detector (Geigel's rule, as in phone echo cancellers): while she plays, what the
 *    microphone hears counts as him only when it is well above what her voice, at the level it is playing now, has
 *    been reaching the microphone. It learns that ratio as she speaks, so loud speakers or a weak canceller raise the
 *    bar and headphones lower it. Talking over her still works.
 * 3. isEcho: whatever got through and was written down is compared with what she said in the last moments, and her
 *    own words are dropped (LiveKit's and Pipecat's "false interruption": she carries on).
 *
 * Plain code, tested with synthetic audio and checked with real audio through this Mac's speakers.
 */

// He must be this much louder than her echo (about 10 dB)
const MARGIN = 3;
// Before anything is learned, her voice is taken to reach the microphone at up to this share of its playing level
const START_COUPLING = 0.6;
// The learned share fades toward the newest readings: about a tenth each 128 ms frame
const FORGET = 0.9;
// Nothing quieter than this is ever his voice over hers
const FLOOR = 0.02;
// When the window cannot know her level (the system voice, which macOS plays), the fixed bar the loop had before
export const BLIND_LEVEL = 0.05;
// Her echo lingers in the room a moment after she stops
export const ECHO_TAIL_MS = 300;

export class EchoGuard {
  private coupling = START_COUPLING;
  // Her level over the last two frames: the echo lags the sound a little
  private recent: number[] = [];

  /** Starts afresh (a new conversation: the room or the volume may have changed). */
  reset(): void {
    this.coupling = START_COUPLING;
    this.recent = [];
  }

  /** Her playing level for this frame, 0 when silent. Call once per microphone frame while she may be audible. */
  push(ref: number): number {
    this.recent.push(ref);
    if (this.recent.length > 2) this.recent.shift();
    return this.reference;
  }

  get reference(): number {
    return this.recent.length ? Math.max(...this.recent) : 0;
  }

  /** The level his voice must pass now. `base`: the room's own bar (the speech gate's threshold). */
  threshold(base: number): number {
    return Math.max(base, FLOOR, this.coupling * this.reference * MARGIN);
  }

  /** What the microphone heard while she played and he was not talking: how much of her reaches it. */
  learn(micLevel: number, bar: number): void {
    const ref = this.reference;
    // Only what is clearly under the bar: his quiet start would otherwise teach it that she is loud, and lock him out
    if (micLevel >= bar / MARGIN) return;
    // Too quiet to say anything about the room
    if (ref < 0.01) return;
    const ratio = Math.min(2, micLevel / ref);
    this.coupling = Math.max(ratio, this.coupling * FORGET);
  }

  get share(): number {
    return this.coupling;
  }
}

// Short words he says to stop her: never dropped as her echo, even when she said them too
const COMMANDS = new Set(['stop', 'wait', 'pause', 'hold', 'hold on', 'no', 'yes', 'okay', 'ok', 'cancel', 'quiet']);

const words = (text: string): string[] =>
  text
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^\p{L}\p{N}' ]+/gu, ' ')
    .split(/\s+/)
    .filter(Boolean);

/**
 * Whether the words written down are her own, heard back: most of them, in order, are in what she said lately. Word
 * pairs are compared, not single words, so his answer that repeats a word of hers is still his.
 */
export function isEcho(heard: string, spoken: readonly string[]): boolean {
  const said = words(spoken.join(' '));
  const got = words(heard);
  if (!got.length || !said.length) return false;
  if (COMMANDS.has(got.join(' '))) return false;
  if (got.length <= 2) return ` ${said.join(' ')} `.includes(` ${got.join(' ')} `);
  const pairs = new Set<string>();
  for (let i = 1; i < said.length; i++) pairs.add(`${said[i - 1]} ${said[i]}`);
  let found = 0;
  for (let i = 1; i < got.length; i++) if (pairs.has(`${got[i - 1]} ${got[i]}`)) found++;
  return found / (got.length - 1) >= 0.6;
}

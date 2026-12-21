/**
 * The voice trace in Ava Brain (#192): one content-free line per sentence Kokoro made, kept in memory. Sizes and times
 * only (how many characters, how long the work took, how long the speech lasts), never the words. Read by
 * `findVoiceProblems` to say when her voice makes speech slower than it plays, or keeps failing.
 */

export const VOICE_TRACE_MAX = 200;

export interface VoiceLine {
  at: number;
  // Characters in the piece: a size, never the text
  chars: number;
  // How long the model worked on it
  workMs: number;
  // How long the speech it made lasts (0 when it failed)
  audioMs: number;
  outcome: 'done' | 'failed' | 'timeout';
}

export class VoiceTrace {
  private lines: VoiceLine[] = [];

  record(line: VoiceLine): void {
    this.lines = [
      {
        at: line.at,
        chars: Math.max(0, Math.round(line.chars)),
        workMs: Math.max(0, Math.round(line.workMs)),
        audioMs: Math.max(0, Math.round(line.audioMs)),
        outcome: line.outcome,
      },
      ...this.lines,
    ].slice(0, VOICE_TRACE_MAX);
  }

  /** Newest first. */
  list(): VoiceLine[] {
    return [...this.lines];
  }
}

/**
 * The floor (docs/team-plan.md §1, #45): one voice at a time. Everything that wants to speak goes through here, in
 * this order: a request that needs his click, then an answer to him, then an update. After one agent speaks, another
 * agent waits until he replies or a pause passes. Quiet and Do not disturb speak nothing by themselves; every spoken
 * line is also kept as a caption. Plain code: the clock and the voice are passed in, so it is tested without a window.
 */

export type FloorKind = 'ask' | 'answer' | 'update';
export type FloorMode = 'talk' | 'quiet' | 'dnd';

const RANK: Record<FloorKind, number> = { ask: 0, answer: 1, update: 2 };

export interface FloorSource {
  id: string;
  name: string;
  color?: string;
  avatar?: string;
}

export interface FloorLine {
  id: string;
  source: FloorSource;
  kind: FloorKind;
  text: string;
  // He asked for this line to be read (the speaker button): it ignores Quiet, mutes and the wait
  requested?: boolean;
}

export interface Caption extends FloorLine {
  at: number;
  // It was said aloud (otherwise it was held back by Quiet, a mute or Stop)
  spoken: boolean;
}

export interface FloorView {
  mode: FloorMode;
  // Stop was said: nothing plays until he resumes
  paused: boolean;
  speaking: FloorLine | null;
  waiting: FloorLine[];
  muted: string[];
}

/** What plays a line; `done` is called once, when it ends (or is stopped). */
export type PlayLine = (line: FloorLine, done: () => void) => void;

export const DEFAULT_HANDOFF_MS = 2 * 60_000;
const MAX_CAPTIONS = 200;

export class Floor {
  private mode: FloorMode = 'talk';
  private paused = false;
  private current: FloorLine | null = null;
  private queue: FloorLine[] = [];
  private muted = new Set<string>();
  private captionList: Caption[] = [];
  // The agent that spoke last, and when: others wait a while after it
  private lastAgent: { id: string; at: number } | null = null;
  private ticket = 0;
  private readonly listeners = new Set<(view: FloorView) => void>();

  constructor(
    private readonly play: PlayLine,
    private readonly stopPlaying: () => void,
    private readonly now: () => number = Date.now,
    private handoffMs: number = DEFAULT_HANDOFF_MS,
  ) {}

  subscribe(listener: (view: FloorView) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  view(): FloorView {
    return {
      mode: this.mode,
      paused: this.paused,
      speaking: this.current,
      waiting: [...this.queue],
      muted: [...this.muted],
    };
  }

  get captions(): readonly Caption[] {
    return this.captionList;
  }

  setHandoff(ms: number): void {
    this.handoffMs = Math.max(0, ms);
    this.pump();
  }

  /** Something wants to speak. A line he asked for plays now, in place of whatever is playing. */
  say(line: FloorLine): void {
    if (line.requested) {
      this.queue = this.queue.filter(waiting => waiting.id !== line.id);
      this.interrupt();
      this.start(line);
      return;
    }
    // Quiet and Do not disturb, and a muted agent, never speak: the line is only a caption
    if (this.mode !== 'talk' || this.muted.has(line.source.id)) {
      this.caption(line, false);
      this.emit();
      return;
    }
    this.queue.push(line);
    this.queue.sort((a, b) => RANK[a.kind] - RANK[b.kind]);
    this.pump();
  }

  /** He answered or typed: the agent that spoke last has had its turn, the next one may talk, and Stop is over. */
  userReplied(): void {
    this.lastAgent = null;
    // Stop paused the queue; what he does next is the cue to carry on
    this.paused = false;
    this.pump();
  }

  /** "Ava, stop": whoever speaks goes quiet and the queue waits until he resumes. */
  stop(): void {
    this.paused = true;
    this.interrupt();
    this.emit();
  }

  resume(): void {
    this.paused = false;
    this.pump();
  }

  /** On to the next one in the queue. */
  skip(): void {
    this.interrupt();
    this.pump();
  }

  /** Quiet or Do not disturb stop what is playing and hold the rest as captions only. */
  setMode(mode: FloorMode): void {
    this.mode = mode;
    if (mode !== 'talk') {
      this.interrupt();
      for (const line of this.queue) this.caption(line, false);
      this.queue = [];
    }
    this.pump();
  }

  mute(sourceId: string, on: boolean): void {
    if (on) {
      this.muted.add(sourceId);
      this.queue = this.queue.filter(line => {
        if (line.source.id !== sourceId) return true;
        this.caption(line, false);
        return false;
      });
      if (this.current && this.current.source.id === sourceId && !this.current.requested) this.interrupt();
    } else {
      this.muted.delete(sourceId);
    }
    this.pump();
  }

  /** How long until a waiting line may speak (null: nothing waits on the clock). The caller ticks `pump` then. */
  wakeInMs(): number | null {
    if (this.current || this.paused || this.mode !== 'talk' || !this.queue.length || !this.lastAgent) return null;
    const left = this.lastAgent.at + this.handoffMs - this.now();
    return left > 0 ? left : 0;
  }

  /** Plays the next line that may speak now. Safe to call at any time. */
  pump(): void {
    if (!this.current && !this.paused && this.mode === 'talk') {
      const next = this.queue.find(line => this.mayStart(line));
      if (next) {
        this.queue = this.queue.filter(line => line !== next);
        this.start(next);
        return;
      }
    }
    this.emit();
  }

  private mayStart(line: FloorLine): boolean {
    // A request for his click is never held back; an update from another agent waits for his reply or the pause
    if (line.kind === 'ask' || !this.lastAgent) return true;
    if (line.source.id === this.lastAgent.id) return true;
    return this.now() - this.lastAgent.at >= this.handoffMs;
  }

  private start(line: FloorLine): void {
    const mine = (this.ticket += 1);
    this.current = line;
    this.caption(line, true);
    this.emit();
    this.play(line, () => {
      if (mine !== this.ticket) return;
      this.current = null;
      if (line.source.id !== 'ava') this.lastAgent = { id: line.source.id, at: this.now() };
      this.pump();
    });
  }

  private interrupt(): void {
    if (!this.current) return;
    this.ticket += 1;
    this.current = null;
    this.stopPlaying();
  }

  private caption(line: FloorLine, spoken: boolean): void {
    // A line played again, or one held back and then asked for, is one caption, now spoken
    const same = this.captionList.findIndex(known => known.id === line.id && !known.spoken && spoken);
    if (same >= 0) {
      this.captionList = this.captionList.map((known, i) =>
        i === same ? { ...known, spoken: true, at: this.now() } : known,
      );
      return;
    }
    this.captionList = [...this.captionList, { ...line, at: this.now(), spoken }].slice(-MAX_CAPTIONS);
  }

  private emit(): void {
    const view = this.view();
    for (const listener of this.listeners) listener(view);
  }
}

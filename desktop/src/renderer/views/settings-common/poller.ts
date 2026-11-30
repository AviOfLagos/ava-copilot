import type { Loaded } from '../ui';

/**
 * One read for many readers: every Settings section showed the same list from Ava Brain and each polled it on its own
 * timer, about one and a half reads a second with Settings open, which ran into Ava Brain's rate limit (429). Readers
 * subscribe here; one timer reads while any is subscribed, and waits longer after each failed read, up to `maxMs`.
 */
export class SharedPoller<T> {
  private readonly listeners = new Set<(loaded: Loaded<T>) => void>();
  private last: Loaded<T> = { state: 'loading' };
  private timer: ReturnType<typeof setTimeout> | null = null;
  private delay: number;
  private inFlight = false;
  private again = false;

  constructor(
    private readonly read: () => Promise<T>,
    private readonly everyMs: number,
    private readonly maxMs: number,
    private readonly timers: {
      set: (fn: () => void, ms: number) => ReturnType<typeof setTimeout>;
      clear: (timer: ReturnType<typeof setTimeout>) => void;
    } = { set: (fn, ms) => setTimeout(fn, ms), clear: timer => clearTimeout(timer) },
  ) {
    this.delay = everyMs;
  }

  /** The last answer now, and every later one; the first reader starts the reads. Returns the unsubscribe. */
  subscribe(listener: (loaded: Loaded<T>) => void): () => void {
    this.listeners.add(listener);
    listener(this.last);
    if (this.listeners.size === 1) this.refresh();
    return () => {
      this.listeners.delete(listener);
      if (this.listeners.size === 0) this.stop();
    };
  }

  /** Reads now (after a change), or right after the read under way. */
  refresh(): void {
    if (this.inFlight) {
      this.again = true;
      return;
    }
    this.stop();
    this.inFlight = true;
    this.read()
      .then(data => {
        this.last = { state: 'ok', data };
        this.delay = this.everyMs;
      })
      .catch((error: Error) => {
        // A failed read keeps the last good answer on screen
        if (this.last.state !== 'ok') this.last = { state: 'error', message: error.message };
        this.delay = Math.min(this.delay * 2, this.maxMs);
      })
      .finally(() => {
        this.inFlight = false;
        for (const listener of this.listeners) listener(this.last);
        if (this.listeners.size === 0) return;
        if (this.again) {
          this.again = false;
          this.refresh();
        } else {
          this.timer = this.timers.set(() => this.refresh(), this.delay);
        }
      });
  }

  /** How long until the next read: longer after failures. */
  get nextDelayMs(): number {
    return this.delay;
  }

  private stop(): void {
    if (this.timer) this.timers.clear(this.timer);
    this.timer = null;
  }
}

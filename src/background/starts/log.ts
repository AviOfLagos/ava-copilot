/**
 * The background's starts, in this browser session (#41): when each began, why (the browser opened, the extension
 * was installed or updated, or a plain wake after Chrome stopped it or it crashed), how long after the one before,
 * and what a stop cut off. Kept in chrome.storage.session, which outlives the service worker but not the browser,
 * so restarts can be lined up with what they interrupted. Times and step names only, never words.
 */

export type StartReason = 'browser_start' | 'install' | 'update' | 'browser_update' | 'wake';

export interface StartEntry {
  at: number;
  reason: StartReason;
  // Since the start before this one, in this browser session; null for the first
  sinceLastMs: number | null;
  // An answer the stop before this start cut off: the step it was on, and how long before this start it was last
  // heard of
  cut?: { what: string; phase: string | null; ms: number };
}

export const START_LOG_KEY = 'background-starts';
export const START_LOG_MAX = 20;

export interface SessionArea {
  get: (key: string) => Promise<Record<string, unknown>>;
  set: (items: Record<string, unknown>) => Promise<void>;
}

const entriesOf = (value: unknown): StartEntry[] => (Array.isArray(value) ? (value as StartEntry[]) : []);

/** This start, added to the log: a wake until a listener says otherwise. */
export function withStart(log: StartEntry[], at: number): StartEntry[] {
  const last = log.at(-1);
  return [...log, { at, reason: 'wake' as const, sinceLastMs: last ? at - last.at : null }].slice(-START_LOG_MAX);
}

/** The newest entry changed by `change`. */
export function withLatest(log: StartEntry[], change: (entry: StartEntry) => StartEntry): StartEntry[] {
  const last = log.at(-1);
  return last ? [...log.slice(0, -1), change(last)] : log;
}

/** One plain line for the console: what a restart cut off, and how this start came about. */
export function describeCut(entry: StartEntry): string {
  const cut = entry.cut;
  const step = cut?.phase ? cut.phase.replace(/_/g, ' ') : 'an unknown step';
  const since =
    entry.sinceLastMs === null
      ? 'the first start this session'
      : `${Math.round(entry.sinceLastMs / 1000)} s after the last start`;
  return `The background restarted with ${cut?.what ?? 'work'} on its way (${step}, last heard of ${Math.round((cut?.ms ?? 0) / 1000)} s before; start: ${entry.reason}, ${since})`;
}

/** The log in one session area; every change reads it fresh, so starts and listeners do not overwrite each other. */
export class StartLog {
  private queue: Promise<unknown> = Promise.resolve();

  constructor(private readonly area: SessionArea) {}

  async entries(): Promise<StartEntry[]> {
    return entriesOf((await this.area.get(START_LOG_KEY))[START_LOG_KEY]);
  }

  private change(next: (log: StartEntry[]) => StartEntry[]): Promise<StartEntry[]> {
    const run = this.queue.then(async () => {
      const log = next(await this.entries());
      await this.area.set({ [START_LOG_KEY]: log });
      return log;
    });
    this.queue = run.catch(() => {});
    return run;
  }

  started(at: number): Promise<StartEntry[]> {
    return this.change(log => withStart(log, at));
  }

  because(reason: StartReason): Promise<StartEntry[]> {
    return this.change(log => withLatest(log, entry => ({ ...entry, reason })));
  }

  /** What the stop before this start cut off; returns the newest entry with it. */
  async cut(what: string, phase: string | null, ms: number): Promise<StartEntry | undefined> {
    return (await this.change(log => withLatest(log, entry => ({ ...entry, cut: { what, phase, ms } })))).at(-1);
  }
}

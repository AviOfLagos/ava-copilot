import { execFile } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import type { AppLog } from './applog';

/**
 * Ava's watcher: a small job macOS keeps running (Contents/Library/LaunchAgents, registered from Settings › Startup).
 * Ava writes a mark when it opens and rewrites it when it quits. Ava is meant to be on: whenever it is gone, the
 * watcher opens it again, whether it crashed, was killed or was quit (a quit to pick up a new build used to leave it
 * closed for good). Only "Turn Ava off" in the menu bar keeps it closed, until he opens it himself. After three
 * reopenings in ten minutes it stops trying.
 *
 * Each tick the watcher also writes its own heartbeat (WATCHER_BEAT), so Ava can tell when macOS has stopped running
 * it (a reinstalled Ava.app leaves the old registration behind, and launchd then fails to start it) and register it
 * again (keep-running.ts).
 */

export const KEEPALIVE_LABEL = 'com.nexprove.ava.keepalive';
export const KEEPALIVE_PLIST = `${KEEPALIVE_LABEL}.plist`;
// Written when Ava opens, rewritten when it quits (see MarkState)
export const RUNNING_MARK = 'running.json';
// Written by the watcher on every tick
export const WATCHER_BEAT = 'watcher.json';
export const EVERY_MS = 20_000;
const REOPEN_MAX = 3;
const REOPEN_WINDOW_MS = 10 * 60_000;

/**
 * Why Ava is not running, as it wrote on its way out:
 * - 'running': it was running (a mark still saying so with no Ava behind it means it crashed or was killed);
 * - 'quit': it was quit (the menu, ⌘Q): it comes back;
 * - 'restart': it is restarting itself (Restart Ava, a new build): the new one is given time to start first;
 * - 'shutdown': the Mac is shutting down or logging out: given time, so a logout is never held up;
 * - 'off': he chose "Turn Ava off": it stays closed.
 */
export type MarkState = 'running' | 'quit' | 'restart' | 'shutdown' | 'off';
export interface Mark {
  state: MarkState;
  pid: number | null;
  at: number;
}

// How long the watcher waits after each kind of exit before opening Ava again
export const GRACE_MS: Record<Exclude<MarkState, 'off'>, number> = {
  running: 0,
  quit: 15_000,
  restart: 60_000,
  shutdown: 3 * 60_000,
};

const STATES: readonly MarkState[] = ['running', 'quit', 'restart', 'shutdown', 'off'];

/**
 * The mark as Ava wrote it. A missing or unreadable mark counts as "quit long ago" (so Ava comes back); a mark from
 * before states existed ({ pid, at }) counts as running.
 */
export function readMark(text: string | null): Mark {
  if (text === null) return { state: 'quit', pid: null, at: 0 };
  try {
    const raw = JSON.parse(text) as { pid?: unknown; at?: unknown; state?: unknown };
    const pid = typeof raw.pid === 'number' && Number.isInteger(raw.pid) && raw.pid > 1 ? raw.pid : null;
    const at = typeof raw.at === 'number' && Number.isFinite(raw.at) ? raw.at : 0;
    const state = STATES.includes(raw.state as MarkState) ? (raw.state as MarkState) : 'running';
    return { state, pid, at };
  } catch {
    return { state: 'quit', pid: null, at: 0 };
  }
}

export function writeMarkText(state: MarkState, pid: number | null, now: number): string {
  return JSON.stringify({ state, pid, at: now });
}

/**
 * Whether that pid is Ava itself: alive, and its executable (not its arguments, which any program can set) is Ava's.
 * A pid reused by another program after Ava was killed does not count.
 */
export function isAva(executable: string | null, program: string): boolean {
  return executable !== null && executable.trim() === program;
}

/** What the watcher does on a tick. */
export function decide(input: {
  running: boolean;
  mark: Mark;
  reopenedAt: number[];
  now: number;
}): 'nothing' | 'wait' | 'reopen' | 'give-up' {
  const { mark } = input;
  if (input.running || mark.state === 'off') return 'nothing';
  if (input.now - mark.at < GRACE_MS[mark.state]) return 'wait';
  const recent = input.reopenedAt.filter(at => input.now - at < REOPEN_WINDOW_MS);
  return recent.length >= REOPEN_MAX ? 'give-up' : 'reopen';
}

const WHY: Record<Exclude<MarkState, 'off'>, string> = {
  running: 'it stopped without being quit',
  quit: 'it was quit, and only "Turn Ava off" keeps it closed',
  restart: 'it did not come back from a restart',
  shutdown: 'it was closed by a logout or shutdown that did not happen',
};

export function runWatch(deps: { program: string; bundle: string; mark: string; beat: string; log: AppLog }): void {
  const reopenedAt: number[] = [];
  let gaveUp = false;
  deps.log('watcher started');
  const act = (running: boolean, mark: Mark) => {
    const now = Date.now();
    const choice = decide({ running, mark, reopenedAt, now });
    if (choice === 'nothing' || choice === 'wait') {
      if (choice === 'nothing') gaveUp = false;
      return;
    }
    if (choice === 'give-up') {
      if (!gaveUp) deps.log('watcher gave up: Ava stopped three times in ten minutes');
      gaveUp = true;
      return;
    }
    reopenedAt.push(now);
    deps.log('watcher reopening Ava', { why: WHY[mark.state as Exclude<MarkState, 'off'>] });
    // -g: in the background, so it does not take his screen (the watcher is no app, so this starts the real Ava)
    execFile('/usr/bin/open', ['-g', deps.bundle], () => undefined);
  };
  const tick = () => {
    try {
      writeFileSync(deps.beat, JSON.stringify({ pid: process.pid, at: Date.now() }), { mode: 0o600 });
    } catch {
      // Ava then says the watcher is not running, which is the truth as far as it can tell
    }
    let text: string | null = null;
    try {
      text = readFileSync(deps.mark, 'utf8');
    } catch {
      // No mark: read as "quit long ago"
    }
    const mark = readMark(text);
    // Whatever the mark says, an Ava still alive (a quit or restart still stopping Ava Brain) is left alone
    if (mark.pid === null) return act(false, mark);
    // comm= is the executable's path as the kernel has it (arguments do not count); a pid that is gone is an error
    execFile('/bin/ps', ['-p', String(mark.pid), '-o', 'comm='], (error, stdout) =>
      act(!error && isAva(String(stdout), deps.program), mark),
    );
  };
  setInterval(tick, EVERY_MS);
  tick();
}

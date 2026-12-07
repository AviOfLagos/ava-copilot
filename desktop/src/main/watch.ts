import { execFile } from 'node:child_process';
import { readFileSync } from 'node:fs';
import type { AppLog } from './applog';

/**
 * Ava's watcher: a small job macOS keeps running (Contents/Library/LaunchAgents, registered from Settings › Startup).
 * Ava writes a mark when it opens and removes it when he quits. If Ava is gone and the mark is still there, it did not
 * quit: something stopped it (a forced kill, a crash). The watcher opens it again, so WhatsApp is not left unanswered.
 * A quit he chose is never undone, and after three reopenings in ten minutes it stops trying.
 */

export const KEEPALIVE_LABEL = 'com.nexprove.ava.keepalive';
export const KEEPALIVE_PLIST = `${KEEPALIVE_LABEL}.plist`;
// Written when Ava opens, removed when it quits
export const RUNNING_MARK = 'running.json';
const EVERY_MS = 20_000;
const REOPEN_MAX = 3;
const REOPEN_WINDOW_MS = 10 * 60_000;

/** The pid Ava wrote in its mark, or null when there is no mark (he quit it) or it cannot be read. */
export function markedPid(text: string | null): number | null {
  if (text === null) return null;
  try {
    const pid = (JSON.parse(text) as { pid?: unknown }).pid;
    return typeof pid === 'number' && Number.isInteger(pid) && pid > 1 ? pid : 0;
  } catch {
    return 0;
  }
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
  marked: boolean;
  reopenedAt: number[];
  now: number;
}): 'nothing' | 'reopen' | 'give-up' {
  if (input.running || !input.marked) return 'nothing';
  const recent = input.reopenedAt.filter(at => input.now - at < REOPEN_WINDOW_MS);
  return recent.length >= REOPEN_MAX ? 'give-up' : 'reopen';
}

export function runWatch(deps: { program: string; bundle: string; mark: string; log: AppLog }): void {
  const reopenedAt: number[] = [];
  let gaveUp = false;
  deps.log('watcher started');
  const act = (running: boolean, marked: boolean) => {
    const now = Date.now();
    const choice = decide({ running, marked, reopenedAt, now });
    if (choice === 'nothing') {
      gaveUp = false;
      return;
    }
    if (choice === 'give-up') {
      if (!gaveUp) deps.log('watcher gave up: Ava stopped three times in ten minutes');
      gaveUp = true;
      return;
    }
    reopenedAt.push(now);
    deps.log('watcher reopening Ava: it stopped without being quit');
    // -g: in the background, so it does not take his screen (the watcher is no app, so this starts the real Ava)
    execFile('/usr/bin/open', ['-g', deps.bundle], () => undefined);
  };
  const tick = () => {
    let text: string | null = null;
    try {
      text = readFileSync(deps.mark, 'utf8');
    } catch {
      // No mark: he quit Ava, or it never opened
    }
    const pid = markedPid(text);
    if (pid === null) return act(false, false);
    if (pid === 0) return act(false, true);
    // comm= is the executable's path as the kernel has it (arguments do not count); a pid that is gone is an error
    execFile('/bin/ps', ['-p', String(pid), '-o', 'comm='], (error, stdout) =>
      act(!error && isAva(String(stdout), deps.program), true),
    );
  };
  setInterval(tick, EVERY_MS);
  tick();
}

import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import type { AppLog } from './applog';

/**
 * Ava's watcher: a small job macOS keeps running (Contents/Library/LaunchAgents, registered from Settings › Startup).
 * Ava writes a mark when it opens and removes it when he quits. If Ava is gone and the mark is still there, it did not
 * quit: something stopped it (a forced kill, a crash). The watcher opens it again, so WhatsApp is not left unanswered.
 * A quit he chose is never undone, and after three reopenings in ten minutes it stops trying.
 */

export const WATCH_FLAG = '--ava-watch';
export const KEEPALIVE_LABEL = 'com.nexprove.ava.keepalive';
export const KEEPALIVE_PLIST = `${KEEPALIVE_LABEL}.plist`;
// Written when Ava opens, removed when it quits
export const RUNNING_MARK = 'running.json';
const EVERY_MS = 20_000;
const REOPEN_MAX = 3;
const REOPEN_WINDOW_MS = 10 * 60_000;

/** Whether `ps` shows Ava itself: the app's own program with no arguments (not a helper, Ava Brain or this watcher). */
export function avaRunning(psArgs: string, program: string): boolean {
  return psArgs
    .split('\n')
    .map(line => line.trim())
    .some(line => line === program || line.startsWith(`${program} -psn`));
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
  const tick = () =>
    execFile('/bin/ps', ['-axo', 'args='], { maxBuffer: 8_000_000 }, (error, stdout) => {
      if (error) return;
      const now = Date.now();
      const choice = decide({
        running: avaRunning(String(stdout), deps.program),
        marked: existsSync(deps.mark),
        reopenedAt,
        now,
      });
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
      // -g: in the background, so it does not take his screen
      execFile('/usr/bin/open', ['-g', deps.bundle], () => undefined);
    });
  setInterval(tick, EVERY_MS);
  tick();
}

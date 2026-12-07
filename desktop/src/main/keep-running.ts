import { EVERY_MS } from './watch';

/**
 * Keeping Ava on without him doing anything (plain rules, no Electron, so they are tested on their own; main.ts acts
 * on them):
 * - a new Ava.app put in /Applications while this one runs (pnpm package:mac -- --install) is noticed, offered as
 *   "Restart to update", and taken by itself once he has been away for a while and Ava Brain has nothing in hand;
 * - the watcher's heartbeat says whether macOS still runs it. A reinstalled Ava.app leaves macOS's registration of the
 *   watcher behind (launchd then fails to start it, "EX_CONFIG", every 30 s), so Ava registers it again: at once when
 *   it opens as a new build, and whenever the heartbeat has gone quiet.
 */

/** What identifies the Ava.app on disk: its Info.plist's inode and time. A reinstall makes a new file. */
export function buildStamp(info: { ino: number; mtimeMs: number } | null): string | null {
  return info ? `${info.ino}:${Math.round(info.mtimeMs)}` : null;
}

/** Whether the Ava.app on disk is not the one this Ava started from. Nothing on disk (moved, mid-copy) is not one. */
export function newBuildInstalled(started: string | null, onDisk: string | null): boolean {
  return started !== null && onDisk !== null && started !== onDisk;
}

// He has not touched the Mac for this long, and Ava Brain has nothing waiting: a restart costs him nothing
export const IDLE_RESTART_SECONDS = 5 * 60;

export function restartNow(input: {
  newBuild: boolean;
  idleSeconds: number;
  // Ava Brain is working on something (queued work), or could not say
  busy: boolean;
}): boolean {
  return input.newBuild && !input.busy && input.idleSeconds >= IDLE_RESTART_SECONDS;
}

export type WatcherState = 'running' | 'not-running' | 'none';
export interface WatcherHealth {
  state: WatcherState;
  // When the watcher last checked on Ava; null when it never has
  seenAt: number | null;
}

// Three missed ticks: macOS is not running it
const QUIET_MS = 3 * EVERY_MS + 10_000;

/** The watcher's heartbeat file, read. `expected` is false when it is not meant to run (switched off, from source). */
export function watcherHealth(text: string | null, now: number, expected: boolean): WatcherHealth {
  let seenAt: number | null = null;
  if (text) {
    try {
      const at = (JSON.parse(text) as { at?: unknown }).at;
      if (typeof at === 'number' && Number.isFinite(at)) seenAt = at;
    } catch {
      seenAt = null;
    }
  }
  if (!expected) return { state: 'none', seenAt };
  return { state: seenAt !== null && now - seenAt <= QUIET_MS ? 'running' : 'not-running', seenAt };
}

// Registered again at most this often while it stays quiet (each time can show macOS's "Background item" notice)
export const REPAIR_EVERY_MS = 30 * 60_000;

export function shouldRepairWatcher(input: {
  health: WatcherHealth;
  // When this Ava last registered it again; null when it has not
  repairedAt: number | null;
  now: number;
}): boolean {
  if (input.health.state !== 'not-running') return false;
  return input.repairedAt === null || input.now - input.repairedAt >= REPAIR_EVERY_MS;
}

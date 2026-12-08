import type { KeepRunningView } from '../shared/ipc';

/** Plain words for keeping Ava on (src/main/keep-running.ts decides; this only says it). */

export function watcherLine(view: KeepRunningView, now: number): string | null {
  const { watcher } = view;
  if (watcher.state === 'none') return null;
  if (watcher.state === 'running') {
    const seconds = Math.max(0, Math.round((now - (watcher.seenAt ?? now)) / 1000));
    return `Ava’s helper is on. It last checked on Ava ${seconds < 5 ? 'just now' : `${seconds} s ago`}, and opens Ava again if it stops.`;
  }
  const since =
    watcher.seenAt === null
      ? ''
      : ` since ${new Date(watcher.seenAt).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })}`;
  return `Ava’s helper, which opens Ava again if it stops, is off${since}. Ava has asked your Mac to start it again. If this stays, turn the switch below off and on.`;
}

export const RESTART_BANNER = 'A new Ava is installed.';
export const RESTART_BANNER_DETAIL = 'Restart to use it. If you step away for 5 minutes, Ava restarts by itself.';

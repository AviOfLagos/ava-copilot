import type { DesktopBrowserEnded, DesktopBrowserLiveReply, DesktopBrowserTask } from '@protocol';

/**
 * The words of the chat's live browser card (docs/desktop-tasks-browser.md, part 1). Pure, so it is tested without a
 * window. What a page said (steps, titles) is shown as plain text, never as anything to follow.
 */

// Steps shown on the card; older ones are behind "earlier steps"
export const STEPS_SHOWN = 5;

export function statusLine(task: DesktopBrowserTask): string {
  const progress = task.progress;
  if (!progress) return 'Handing it to your browser…';
  switch (progress.status) {
    case 'paused':
      return 'Paused. Press Go on, or finish it yourself in Brave (after 5 minutes Ava stops waiting and leaves it to you).';
    case 'waiting':
      return 'Waiting for your click in the browser.';
    case 'retrying':
      return progress.activity ? `Trying again: ${progress.activity}` : 'Trying that step again…';
    default:
      return progress.activity || 'Working in your browser…';
  }
}

/** How long it has run, said short: "12 s", "3 min". */
export function ranFor(startedAt: number, now: number): string {
  const seconds = Math.max(0, Math.round((now - startedAt) / 1000));
  return seconds < 60 ? `${seconds} s` : `${Math.round(seconds / 60)} min`;
}

/** The steps to show, newest last, and how many earlier ones are not shown. */
export function shownSteps(task: DesktopBrowserTask): { steps: string[]; earlier: number } {
  const all = task.progress?.steps ?? [];
  return { steps: all.slice(-STEPS_SHOWN), earlier: Math.max(0, all.length - STEPS_SHOWN) };
}

/** The one line when Ava needed the browser and it is away; null when there is nothing to say. */
export function awayLine(live: Pick<DesktopBrowserLiveReply, 'connected' | 'needed' | 'tasks'>): string | null {
  if (live.connected) return null;
  if (live.tasks.some(task => !task.progress)) return 'Brave isn’t connected yet, so this task waits for it.';
  return live.needed ? 'Brave isn’t connected, so I can’t use web pages right now.' : null;
}

/** How often to read the card: fast while something runs, slowly otherwise. */
export function readEvery(
  live: Pick<DesktopBrowserLiveReply, 'tasks'> | null,
  working: boolean,
  // A running task's card is on screen: its picture comes about once a second
  watching = false,
): number {
  if (watching && (live?.tasks.length ?? 0) > 0) return WATCH_READ_MS;
  return working || (live?.tasks.length ?? 0) > 0 ? 1500 : 6000;
}

// While a card is watched: how often the window reads, and how often it says it is watching (fresh for 5 s)
export const WATCH_READ_MS = 1000;
export const WATCH_BEAT_MS = 2000;
// A picture newer than this is "Live"
export const LIVE_FRESH_MS = 6000;

/** Whether the window should say it is watching this task: it runs, and Ava has control. */
export function watchable(task: DesktopBrowserTask): boolean {
  const status = task.progress?.status;
  return status === 'running' || status === 'retrying';
}

/** The frames the window keeps by task id, with a reply's newer ones taken in and ended tasks dropped. */
export function keepFrames(
  kept: Record<string, { frame: string; at: number }>,
  tasks: DesktopBrowserTask[],
): Record<string, { frame: string; at: number }> {
  const next: Record<string, { frame: string; at: number }> = {};
  for (const task of tasks) {
    if (task.frame && typeof task.frameAt === 'number') next[task.id] = { frame: task.frame, at: task.frameAt };
    else if (kept[task.id]) next[task.id] = kept[task.id];
  }
  return next;
}

/** The picture to show for a task: the larger frame when there is one, else the small one that comes with the steps. */
export function pictureOf(task: DesktopBrowserTask, kept: { frame: string; at: number } | undefined): string | null {
  return kept?.frame ?? task.progress?.thumb ?? null;
}

/** The chip over the picture, or null: "Live" while fresh frames come, amber words while he has control. */
export function pictureChip(
  task: DesktopBrowserTask,
  kept: { at: number } | undefined,
  now: number,
): { words: string; tone: 'live' | 'hold' | 'still' } | null {
  const status = task.progress?.status;
  if (status === 'paused') return { words: 'You have control', tone: 'hold' };
  if (status === 'waiting') return { words: 'Needs your click', tone: 'hold' };
  if (!kept) return null;
  if (now - kept.at <= LIVE_FRESH_MS) return { words: 'Live', tone: 'live' };
  // Only the tab that shows in its window can be pictured
  return { words: 'Last picture · working in a tab that isn’t showing', tone: 'still' };
}

export function endedLine(ended: Pick<DesktopBrowserEnded, 'outcome' | 'startedAt' | 'endedAt'>): string {
  return `${ended.outcome === 'stopped' ? 'Stopped' : 'Finished'} after ${ranFor(ended.startedAt, ended.endedAt)}`;
}

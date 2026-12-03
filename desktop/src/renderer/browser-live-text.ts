import type { DesktopBrowserLiveReply, DesktopBrowserTask } from '@protocol';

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
export function readEvery(live: Pick<DesktopBrowserLiveReply, 'tasks'> | null, working: boolean): number {
  return working || (live?.tasks.length ?? 0) > 0 ? 1500 : 6000;
}

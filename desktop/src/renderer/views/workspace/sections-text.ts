import type { DesktopMemoryNote, DesktopTask } from '@protocol';

/**
 * Tasks, Meetings, Knowledge and Memory inside a workspace (direction B, #422): the words of their lists. Plain code.
 */

export type TaskStatus = 'open' | 'done' | 'dropped';

/** Open first (the soonest due first, then the newest), then done, then dropped. */
export function tasksInOrder(tasks: readonly DesktopTask[]): DesktopTask[] {
  const rank = (task: DesktopTask) => (task.status === 'open' ? 0 : task.status === 'done' ? 1 : 2);
  return [...tasks].sort(
    (a, b) => rank(a) - rank(b) || (a.due ?? '9999').localeCompare(b.due ?? '9999') || b.updatedAt - a.updatedAt,
  );
}

/** A task's state in a word: "Doing", "Open", "Done", "Dropped". */
export function taskState(task: Pick<DesktopTask, 'status' | 'doing'>): string {
  if (task.status === 'open') return task.doing ? 'Doing' : 'Open';
  return task.status === 'done' ? 'Done' : 'Dropped';
}

/**
 * What Ava remembers in this workspace: what waits for his OK first (here or everywhere: he has to see it), then what
 * is kept here, then what is kept for everywhere.
 */
export function memoryHere(notes: readonly DesktopMemoryNote[], workspaceId: string) {
  const mine = (note: DesktopMemoryNote) => note.workspaceId === workspaceId || note.workspaceId === null;
  const newest = (a: DesktopMemoryNote, b: DesktopMemoryNote) => b.at - a.at;
  return {
    waiting: notes.filter(note => note.status === 'proposed' && mine(note)).sort(newest),
    here: notes.filter(note => note.status === 'active' && note.workspaceId === workspaceId).sort(newest),
    everywhere: notes.filter(note => note.status === 'active' && note.workspaceId === null).sort(newest),
  };
}

/** "Dec 4", or "Dec 4, 2025" when it is not this year. */
export function dayWords(at: number, now: number): string {
  const date = new Date(at);
  const thisYear = date.getFullYear() === new Date(now).getFullYear();
  return date.toLocaleDateString('en-US', { month: 'short', day: 'numeric', ...(thisYear ? {} : { year: 'numeric' }) });
}

/** Where a knowledge item came from, in a word ("note", "meeting", "page"…), capitalised. */
export function fromWords(from: string | null): string {
  if (!from) return 'Other';
  return from.charAt(0).toUpperCase() + from.slice(1);
}

/** A web address safe to open as a link: http or https only, else null (shown as text, never as a link). */
export function webLink(url: string): string | null {
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:' ? parsed.href : null;
  } catch {
    return null;
  }
}

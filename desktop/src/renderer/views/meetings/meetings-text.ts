import type { BrainMeeting, DesktopMeetingEntry } from '@protocol';

/**
 * Words of the Meetings view (docs/desktop-port.md §3, wave 2 "meetings"), the extension's own where it has them:
 * plain functions, tested.
 */

const dayKey = (at: number) => {
  const date = new Date(at);
  return `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}`;
};

/** "Today", "Yesterday", or the date ("Mon, 24 Nov"; with the year when it is not this year). */
export function dayLabel(at: number, now: number): string {
  if (dayKey(at) === dayKey(now)) return 'Today';
  if (dayKey(at) === dayKey(now - 86_400_000)) return 'Yesterday';
  const sameYear = new Date(at).getFullYear() === new Date(now).getFullYear();
  return new Date(at).toLocaleDateString(undefined, {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    ...(sameYear ? {} : { year: 'numeric' }),
  });
}

/** The list by day, newest day first, in the order given within a day. */
export function byDay(
  meetings: readonly DesktopMeetingEntry[],
  now: number,
): { label: string; meetings: DesktopMeetingEntry[] }[] {
  const groups: { key: string; label: string; meetings: DesktopMeetingEntry[] }[] = [];
  for (const meeting of meetings) {
    const key = dayKey(meeting.startedAt);
    const last = groups.at(-1);
    if (last?.key === key) last.meetings.push(meeting);
    else groups.push({ key, label: dayLabel(meeting.startedAt, now), meetings: [meeting] });
  }
  return groups.map(({ label, meetings: items }) => ({ label, meetings: items }));
}

/** "45 min", "1 h 5 min"; null when it never ended. */
export function duration(startedAt: number, endedAt: number | null): string | null {
  if (endedAt === null || endedAt < startedAt) return null;
  const minutes = Math.max(1, Math.round((endedAt - startedAt) / 60_000));
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  if (!hours) return `${minutes} min`;
  return rest ? `${hours} h ${rest} min` : `${hours} h`;
}

export const clock = (at: number) => new Date(at).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });

/** The meeting's line under its title: when, how long, where, and whether its notes could be written. */
export function meetingMeta(meeting: Pick<DesktopMeetingEntry, 'startedAt' | 'endedAt' | 'platform' | 'workspace'>) {
  const long = duration(meeting.startedAt, meeting.endedAt);
  return [clock(meeting.startedAt), long, meeting.platform || null, meeting.workspace]
    .filter((part): part is string => Boolean(part))
    .join(' · ');
}

/** The status the extension shows on a meeting page. */
export function statusLine(meeting: Pick<BrainMeeting, 'status' | 'startedAt' | 'endedAt' | 'error'>): string {
  if (meeting.status === 'failed') return `Could not write the notes: ${meeting.error || 'something went wrong'}`;
  const long = duration(meeting.startedAt, meeting.endedAt);
  return long ? `Done · ${long} recorded` : 'Done';
}

/** Where a task the meeting made stands on the task board. */
export function taskStatusLabel(status: 'open' | 'done' | 'dropped' | null): string | null {
  if (status === 'done') return 'Done';
  if (status === 'dropped') return 'Dropped';
  if (status === 'open') return 'On the board';
  return null;
}

/** Said when the transcript was cut to what Ava Brain keeps; null when it is whole. */
export function transcriptCut(meeting: Pick<BrainMeeting, 'transcript' | 'transcriptChars'>): string | null {
  if (meeting.transcriptChars <= meeting.transcript.length) return null;
  const percent = Math.max(1, Math.floor((meeting.transcript.length / meeting.transcriptChars) * 100));
  return `This transcript is long: the first ${percent}% is here. The whole transcript is on the meeting’s page in the browser.`;
}

/** Whether Ava Brain has his meetings, and whether the browser keeps them current; null when all is well. */
export function meetingsFreshness(view: {
  imported: boolean;
  receivedAt: number | null;
  live: boolean;
}): string | null {
  if (!view.imported) {
    return 'Your meeting notes are in your browser. In your browser, click the Ava icon, open Settings › Ava Brain and click Import into Ava Brain. You do this once; new notes show up here after that.';
  }
  if (view.receivedAt === null) return 'Your meeting notes come from the browser: they show here once it is open.';
  if (!view.live) return 'The browser is closed, so these are your meeting notes as of when it was last open.';
  return null;
}

/**
 * The words he asks Ava in the chat, about one meeting. The title can come from a calendar invite anyone can send, so
 * it goes in short, on one line, and without quote marks of its own.
 */
export function askWords(meeting: Pick<BrainMeeting, 'title' | 'startedAt'>, question: string, now: number): string {
  const title = meeting.title
    .replace(/[\s“”"]+/g, ' ')
    .trim()
    .slice(0, 80);
  return `About my meeting “${title}” (${dayLabel(meeting.startedAt, now)}): ${question.trim()}`;
}

// A Meet tab's own title is its call code ("Meet - abc-defg-hij"): a name nobody gave the call
const CALL_CODE_TITLE = /^(?:Google\s+)?Meet\s*[-–—]\s*[a-z]{3}-[a-z]{4}-[a-z]{3}$/i;

/** The name to show: a Meet call code reads as "Google Meet call" (#352). */
export function meetingTitle(meeting: Pick<DesktopMeetingEntry, 'title' | 'platform'>): string {
  const title = meeting.title.trim();
  if (CALL_CODE_TITLE.test(title)) return 'Google Meet call';
  return title || `${meeting.platform || 'A'} call`;
}

/** No notes to read: the notes failed, or nothing was heard to transcribe. */
export function hasNoNotes(meeting: Pick<DesktopMeetingEntry, 'status' | 'snippet'>): boolean {
  return meeting.status === 'failed' || /^Nothing was transcribed/i.test(meeting.snippet?.trim() ?? '');
}

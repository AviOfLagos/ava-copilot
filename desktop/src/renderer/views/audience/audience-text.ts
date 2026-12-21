import type { MirrorAudience } from '@protocol';

/**
 * The Audience pane's words (docs/audience-builder.md), kept apart from the view so they are tested on their own.
 * A number not read yet says so; it is never 0.
 */

export const AUDIENCE_HINT =
  'Ava finds the people you describe, and plans follows, likes and replies at a person’s pace. Nothing goes out until you tick it.';

export const ENABLE_WORDS =
  'Switch on the audience builder for this workspace? Ava starts reading X for the people you described and plans follows, likes and replies. Each one waits for your tick.';

export const FREE_FIRE_WORDS =
  'Free fire lets Ava follow, like and reply without asking, within the caps and hours. Turn it on?';

/** "founder, product manager" → ["founder", "product manager"]: trimmed, lower-case, no blanks or repeats. */
export function parseList(text: string, max = 20): string[] {
  const out: string[] = [];
  for (const part of text.split(/[,\n]/)) {
    const word = part.trim().toLowerCase().slice(0, 60);
    if (word && !out.includes(word)) out.push(word);
  }
  return out.slice(0, max);
}

export const listText = (list: readonly string[]) => list.join(', ');

const notRead = (value: number | null, words: (n: number) => string) =>
  value === null ? 'not read yet' : words(value);

/** The insight numbers as short lines. */
export function insightLines(insight: MirrorAudience['insight']): { label: string; value: string }[] {
  return [
    { label: 'People reached', value: String(insight.reached) },
    { label: 'Follows · likes · replies', value: `${insight.follows} · ${insight.likes} · ${insight.replies}` },
    {
      label: 'Follow-backs',
      value: notRead(insight.followBacks, n => `${n} of ${insight.checked} checked`),
    },
    {
      label: 'Mutuals this week',
      value: notRead(insight.mutualsThisWeek, n =>
        insight.mutualsLastWeek === null ? String(n) : `${n} (last week ${insight.mutualsLastWeek})`,
      ),
    },
  ];
}

const KIND_WORDS: Record<MirrorAudience['waiting'][number]['kind'], string> = {
  follow: 'Follow',
  like: 'Like a post by',
  reply: 'Reply in a thread with',
  open: 'Open the page of',
};

/** "Follow @name (Jane Doe)" for one planned action. */
export function actionLine(item: Pick<MirrorAudience['waiting'][number], 'kind' | 'handle' | 'name'>): string {
  return `${KIND_WORDS[item.kind]} @${item.handle}${item.name ? ` (${item.name})` : ''}`;
}

/** Why it stopped, in his words. */
export function stoppedLine(stopped: NonNullable<MirrorAudience['stopped']>): string {
  if (stopped.reason === 'avi') return 'Stopped by you.';
  if (stopped.reason === 'challenge') {
    return `Stopped: the platform pushed back (${stopped.detail}). Look at the account in your browser before you start again.`;
  }
  return `Stopped: ${stopped.detail}`;
}

/** One line of the log. */
export function logLine(entry: MirrorAudience['log'][number], now: number): string {
  const minutes = Math.max(0, Math.round((now - entry.at) / 60_000));
  const when =
    minutes < 1
      ? 'just now'
      : minutes < 60
        ? `${minutes} min ago`
        : minutes < 24 * 60
          ? `${Math.round(minutes / 60)} h ago`
          : `${Math.round(minutes / (24 * 60))} d ago`;
  const who = entry.handle ? ` @${entry.handle}` : '';
  const how = entry.ok ? '' : ' (did not go through)';
  return `${when} · ${entry.kind}${who}${how}${entry.detail ? ` — ${entry.detail}` : ''}`;
}

/** The pace in one line. */
export function paceLine(audience: Pick<MirrorAudience, 'caps' | 'hours'>): string {
  const days = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const pad = (hour: number) => `${String(hour).padStart(2, '0')}:00`;
  const shown = audience.hours.days.length === 7 ? 'every day' : audience.hours.days.map(day => days[day]).join(' ');
  return `Up to ${audience.caps.followsPerHour} follows an hour and ${audience.caps.followsPerDay} a day, ${audience.caps.likesPerDay} likes, ${audience.caps.repliesPerDay} replies; ${pad(audience.hours.start)}–${pad(audience.hours.end)}, ${shown}.`;
}

/** A reply he wrote, checked as the browser will check it, or the reason it will be refused. */
export function replyProblem(text: string): string | null {
  const clean = text.trim();
  if (clean.length < 20 || clean.length > 280) return 'A reply is 20–280 characters.';
  if (/\n/.test(clean)) return 'Keep a reply to one paragraph.';
  if (/https?:\/\/|www\./i.test(clean)) return 'No links in a reply.';
  if (/(^|\s)@[A-Za-z0-9_]/.test(clean)) return 'No @mentions in a reply.';
  if (/(^|\s)#[\p{L}\p{N}_]/u.test(clean)) return 'No hashtags in a reply.';
  return null;
}

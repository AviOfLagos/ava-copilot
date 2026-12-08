import type { DiagnosticEntry } from '@protocol';

/** Words for Settings › Diagnostics (#177). Plain functions, tested on their own. */

const KIND: Record<DiagnosticEntry['kind'], string> = {
  tools_cut: 'Connector tools left out',
  tell_failed: 'A WhatsApp notice was not sent',
  start_failed: 'Did not start',
  job_stuck: 'A task looks stuck',
};

const NEXT: Record<DiagnosticEntry['kind'], string> = {
  tools_cut: 'Ava only sees the first tools a connector lists. Turn off tools you do not need in Connections.',
  tell_failed: 'Check WhatsApp is linked in Connections; the result is still in Tasks.',
  start_failed: 'Quit and reopen Ava. If it keeps happening, Help shows what is not working.',
  job_stuck: 'Open Tasks and stop it, then run it again.',
};

export const kindTitle = (kind: DiagnosticEntry['kind']) => KIND[kind];
export const kindNext = (kind: DiagnosticEntry['kind']) => NEXT[kind];

/** "3 times, last at 09:05" or "once, at 09:05". */
export function seenLine(entry: DiagnosticEntry, timeZone?: string): string {
  const when = new Date(entry.lastAt).toLocaleString('en-GB', { timeZone, dateStyle: 'short', timeStyle: 'short' });
  return entry.count === 1 ? `Once, at ${when}` : `${entry.count} times, last at ${when}`;
}

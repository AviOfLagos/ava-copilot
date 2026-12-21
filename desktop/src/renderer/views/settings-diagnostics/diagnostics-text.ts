import type { DiagnosticEntry, DiagnosticFinding, FindingReviewItem, FindingState } from '@protocol';
import { ISSUES_URL } from '../help/feedback';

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

/**
 * The report a person can copy or file (#192): findings and quiet failures as counts, codes and names Ava chose. It
 * never holds anything said, typed or read, because nothing like that is in what it is made from.
 */
export function reportText(findings: DiagnosticFinding[], entries: DiagnosticEntry[], version: string): string {
  const lines = [`Ava diagnostics report (Ava app ${version})`, ''];
  if (findings.length) {
    lines.push('Findings:');
    for (const finding of findings) lines.push(`- [${finding.id}] ${finding.title}: ${finding.evidence}`);
    lines.push('');
  }
  if (entries.length) {
    lines.push('Quiet failures:');
    for (const entry of entries) {
      lines.push(
        `- ${kindTitle(entry.kind)}: ${entry.name} (${entry.count}×${entry.detail ? `, ${entry.detail}` : ''})`,
      );
    }
  }
  if (!findings.length && !entries.length) lines.push('Nothing found.');
  return lines.join('\n').trim();
}

/**
 * A pre-filled GitHub issue for one finding, labelled self-report. The finding's id is in the title, so the same
 * problem is found by search instead of filed twice. Nothing is sent from the app: it opens in his browser.
 */
export function findingIssueUrl(finding: DiagnosticFinding | FindingState, version: string): string {
  const state = finding as Partial<FindingState>;
  const body = [
    `Found by Ava's own diagnostics (Ava app ${version}). Counts and codes only; nothing said or read is included.`,
    '',
    `**What was measured:** ${finding.evidence}`,
    '',
    `**What Ava suggests:** ${finding.fix}`,
  ];
  if (state.seen) body.push('', `**Seen:** ${state.seen} ${state.seen === 1 ? 'time' : 'times'}.`);
  if (state.analysis) {
    // Fenced, so nothing in the model's words links, mentions or renders
    body.push(
      '',
      "**My model's reading of the report** (a guess to check):",
      '```text',
      state.analysis.text.replaceAll('```', "'''"),
      '```',
    );
  }
  const params = new URLSearchParams({
    title: `[self-report:${finding.id}] ${finding.title}`,
    labels: 'self-report',
    body: body.join('\n'),
  });
  return `${ISSUES_URL}?${params}`;
}

/** "Seen 4 times since 12/12/2026", or nothing for a finding the book has not counted yet. */
export function findingSeenLine(finding: FindingState, timeZone?: string): string | null {
  if (!finding.seen) return null;
  const since = finding.firstAt
    ? ` since ${new Date(finding.firstAt).toLocaleDateString('en-GB', { timeZone, dateStyle: 'short' })}`
    : '';
  return finding.seen === 1 ? `Seen once${since}` : `Seen ${finding.seen} times${since}`;
}

/** One weekly review row: "#212 · fired 9 times this week (open)". */
export function reviewLine(item: FindingReviewItem): string {
  const times =
    item.thisWeek === 0 ? 'not this week' : item.thisWeek === 1 ? 'once this week' : `${item.thisWeek} times this week`;
  return `#${item.issue.number} · fired ${times}, ${item.seen} in all${item.issue.state === 'closed' ? ' (closed)' : ''}`;
}

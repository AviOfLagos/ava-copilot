import { describe, expect, it } from 'vitest';
import {
  findingIssueUrl,
  kindNext,
  kindTitle,
  reportText,
  seenLine,
} from '../views/settings-diagnostics/diagnostics-text';
import { DIAGNOSTIC_KINDS } from '@protocol';

describe('Settings › Diagnostics words (#177)', () => {
  it('has a title and a next step for every kind', () => {
    for (const kind of DIAGNOSTIC_KINDS) {
      expect(kindTitle(kind)).toBeTruthy();
      expect(kindNext(kind)).toMatch(/\.$/);
    }
  });

  it('says how often and when', () => {
    const at = Date.UTC(2026, 11, 8, 9, 5);
    const entry = { kind: 'tools_cut' as const, name: 'Linear', detail: null, count: 1, firstAt: at, lastAt: at };
    expect(seenLine(entry, 'UTC')).toBe('Once, at 08/12/2026, 09:05');
    expect(seenLine({ ...entry, count: 3 }, 'UTC')).toBe('3 times, last at 08/12/2026, 09:05');
  });
});

describe('the report and the issue (#192)', () => {
  const finding = {
    id: 'runs-slow',
    title: 'Answers are slow',
    evidence: '6 answers, middle 50 s',
    fix: 'Try a faster model.',
  };
  it('a report holds findings and quiet failures as codes and counts', () => {
    const entry = {
      kind: 'tell_failed' as const,
      name: 'A task’s result on WhatsApp',
      detail: null,
      count: 2,
      firstAt: 1,
      lastAt: 2,
    };
    expect(reportText([finding], [entry], '0.4.0')).toBe(
      [
        'Ava diagnostics report (Ava app 0.4.0)',
        '',
        'Findings:',
        '- [runs-slow] Answers are slow: 6 answers, middle 50 s',
        '',
        'Quiet failures:',
        '- A WhatsApp notice was not sent: A task’s result on WhatsApp (2×)',
      ].join('\n'),
    );
    expect(reportText([], [], '0.4.0')).toMatch(/Nothing found\.$/);
  });
  it('an issue is pre-filled, labelled self-report, with the finding id in its title', () => {
    const url = new URL(findingIssueUrl(finding, '0.4.0'));
    expect(url.origin + url.pathname).toBe('https://github.com/AviOfLagos/ava-copilot/issues/new');
    expect(url.searchParams.get('title')).toBe('[self-report:runs-slow] Answers are slow');
    expect(url.searchParams.get('labels')).toBe('self-report');
    expect(url.searchParams.get('body')).toContain('Try a faster model.');
  });
});

import { describe, expect, it } from 'vitest';
import {
  findingIssueUrl,
  findingSeenLine,
  reviewLine,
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

describe('self-diagnosis words (#192)', () => {
  const finding = {
    id: 'voice-slow',
    title: 'Her voice makes speech slower than it plays',
    evidence: 'speed 0.40',
    fix: 'Pick the system voice.',
    seen: 4,
    firstAt: Date.UTC(2026, 11, 12, 9),
    analysis: { text: 'Likely cause: load. ```injected``` [link](https://x.y)', at: 1 },
    issue: null,
  };

  it('puts how often and the model reading, fenced, in the pre-filled issue', () => {
    const url = new URL(findingIssueUrl(finding, '1.0.0'));
    const body = url.searchParams.get('body') ?? '';
    expect(url.searchParams.get('title')).toBe('[self-report:voice-slow] Her voice makes speech slower than it plays');
    expect(body).toContain('**Seen:** 4 times.');
    expect(body).toContain('```text\nLikely cause: load.');
    // The model cannot close the fence early
    expect(body.match(/```/g)).toHaveLength(2);
  });

  it('says how often a finding was seen, and how often a filed one fired this week', () => {
    expect(findingSeenLine(finding, 'UTC')).toBe('Seen 4 times since 12/12/2026');
    expect(findingSeenLine({ ...finding, seen: 0 })).toBeNull();
    const item = {
      id: 'voice-slow',
      title: 't',
      thisWeek: 9,
      seen: 30,
      lastAt: 1,
      issue: { number: 212, url: 'u', state: 'open' as const },
    };
    expect(reviewLine(item)).toBe('#212 · fired 9 times this week, 30 in all');
    expect(reviewLine({ ...item, thisWeek: 1, issue: { ...item.issue, state: 'closed' } })).toBe(
      '#212 · fired once this week, 30 in all (closed)',
    );
  });
});

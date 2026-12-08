import { describe, expect, it } from 'vitest';
import {
  askWords,
  kindLabel,
  kindsOf,
  safeUrl,
  shortDate,
  sourceLine,
  sourceName,
  tidyTitle,
} from '../views/knowledge/knowledge-text';

describe('Knowledge titles and dates (#352)', () => {
  it('drops the seconds a clock put in a title, and shows an ISO date as a short day', () => {
    expect(tidyTitle('Heard 12/8/2026, 10:31:22 PM')).toBe('Heard 12/8/2026, 10:31 PM');
    expect(tidyTitle('Plan for 2026')).toBe('Plan for 2026');
    expect(tidyTitle('Recording 1:02:03')).toBe('Recording 1:02:03');
    expect(shortDate('2026-12-08', 'en-GB')).toBe('8 Dec 2026');
    expect(shortDate('2026-12-08T22:31:00Z', 'en-GB')).toMatch(/Dec 2026/);
    expect(shortDate('last week')).toBe('last week');
  });
});

describe('the Knowledge view’s words', () => {
  it('names each kind as the extension does, notes first', () => {
    expect(kindLabel('thread')).toBe('Chat');
    expect(kindLabel(null)).toBe('Other');
    expect(kindsOf({ page: 2, note: 1, meeting: 0, mystery: 3 })).toEqual([
      { from: 'note', label: 'Notes', count: 1 },
      { from: 'page', label: 'Pages', count: 2 },
      { from: 'mystery', label: 'Other', count: 3 },
    ]);
  });

  it('links only https pages, never a script or a file', () => {
    expect(safeUrl('https://example.com/a')).toBe('https://example.com/a');
    for (const url of ['javascript:alert(1)', 'file:///etc/hosts', 'http://example.com', 'not a url', null]) {
      expect(safeUrl(url)).toBeNull();
    }
  });

  it('asks Ava about the knowledge base in the chat', () => {
    expect(askWords('  what did we decide on pricing? ')).toBe(
      'From my knowledge base: what did we decide on pricing?',
    );
  });
});

describe('files and links he added', () => {
  const base = { builtin: false, state: 'kept' as const, detail: '', files: 0, readAt: null };
  it('names a source as he would', () => {
    expect(sourceName({ kind: 'folder', target: '/Users/someone/Documents/Ava', builtin: true })).toBe(
      'Documents › Ava',
    );
    expect(sourceName({ kind: 'file', target: '/Users/someone/Work/plan.pdf', builtin: false })).toBe('plan.pdf');
    expect(sourceName({ kind: 'folder', target: '/Users/someone/Work/', builtin: false })).toBe('Work');
    expect(sourceName({ kind: 'link', target: 'https://example.com/guide', builtin: false })).toBe('example.com/guide');
    expect(kindLabel('file')).toBe('File');
    expect(kindLabel('link')).toBe('Link');
  });

  it('says where it is and how it stands', () => {
    const now = 10 * 60_000;
    expect(sourceLine({ ...base, kind: 'folder', target: '/Users/someone/Work', files: 3, readAt: 0 }, now)).toBe(
      '~/Work · 3 files · read 10 min ago',
    );
    expect(
      sourceLine(
        { ...base, kind: 'link', target: 'https://example.com', state: 'failed', detail: 'The page answered 404.' },
        now,
      ),
    ).toBe('Web page · Could not read it: The page answered 404.');
    expect(
      sourceLine(
        { ...base, kind: 'folder', target: '/Users/someone/Documents/Ava', builtin: true, state: 'missing' },
        now,
      ),
    ).toContain('Not made yet');
  });
});

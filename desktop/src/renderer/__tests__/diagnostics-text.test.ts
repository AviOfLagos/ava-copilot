import { describe, expect, it } from 'vitest';
import { kindNext, kindTitle, seenLine } from '../views/settings-diagnostics/diagnostics-text';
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

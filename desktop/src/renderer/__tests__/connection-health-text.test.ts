import { describe, expect, it } from 'vitest';
import type { ConnectionHealth } from '@protocol';
import { fixingWords, healthSummary, shownHealth } from '../views/connections/health-text';

const item = (id: ConnectionHealth['id'], state: ConnectionHealth['state'], fix: ConnectionHealth['fix'] = null) =>
  ({ id, name: id, state, line: '', fix, fixLabel: fix ? 'Fix' : null, okAt: null }) as ConnectionHealth;

describe('connection health words (#12)', () => {
  it('sums up how many need him, and lists those first, leaving out what is not set up', () => {
    const items = [item('browser', 'ok'), item('docker', 'attention', 'start_docker'), item('whatsapp', 'off')];
    expect(healthSummary({ ok: true, checkedAt: 1, items })).toBe('1 connection needs your attention.');
    expect(shownHealth(items).map(entry => entry.id)).toEqual(['docker', 'browser']);
    expect(healthSummary({ ok: true, checkedAt: 1, items: [item('browser', 'ok'), item('docker', 'ok')] })).toBe(
      'All 2 connections work.',
    );
    expect(healthSummary({ ok: true, checkedAt: 1, items: [item('browser', 'off')] })).toBe(
      'Nothing is connected yet.',
    );
    expect(fixingWords(item('docker', 'attention', 'start_docker'))).toMatch(/minute/);
  });
});

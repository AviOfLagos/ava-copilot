import { describe, expect, it } from 'vitest';
import type { DesktopAgent } from '@protocol';
import { clashText, describeRequest, stale, teamShape, waitingFirst, when } from '../agents-text';

const agent = (overrides: Partial<DesktopAgent>): DesktopAgent => ({
  id: 'a',
  name: 'Agent',
  avatar: '🤖',
  state: 'idle',
  pausedReason: null,
  charter: null,
  owns: [],
  workspace: null,
  lead: false,
  instructions: 'Do it',
  nextRunAt: null,
  wakesOn: 'only when asked',
  lastRun: null,
  waiting: null,
  changeWaiting: false,
  request: null,
  draftAt: null,
  clash: null,
  personality: null,
  voice: null,
  memory: { count: 0, recent: [] },
  publishes: [],
  subscribes: [],
  spentTodayUsd: 0,
  ...overrides,
});

describe('the Agents screen', () => {
  it('shows the team as lead, owners and the rest, with who hands work to whom; drafts are not on it', () => {
    const shape = teamShape([
      agent({ id: 'l', name: 'Lead', lead: true, subscribes: ['found'] }),
      agent({ id: 's', name: 'Social', owns: ['social posts'], publishes: ['found'] }),
      agent({ id: 'w', name: 'Watcher' }),
      agent({ id: 'd', name: 'Draft', state: 'draft', owns: ['mail'] }),
    ]);
    expect(shape.leads.map(item => item.name)).toEqual(['Lead']);
    expect(shape.owners.map(item => item.name)).toEqual(['Social']);
    expect(shape.others.map(item => item.name)).toEqual(['Watcher']);
    expect(shape.handoffs).toEqual([{ from: 'Social', to: 'Lead', topic: 'found' }]);
  });

  it('puts what waits for him first, and says when the browser is closed', () => {
    expect(waitingFirst([agent({ id: 'x' }), agent({ id: 'y', waiting: 'a change to apply' })]).map(a => a.id)).toEqual(
      ['y'],
    );
    expect(stale(null, 0)).toBe(true);
    expect(stale({ at: 0 }, 1000)).toBe(true);
    expect(stale({ at: 1000 }, 5000)).toBe(false);
    expect(stale({ at: 1000 }, 60_000)).toBe(true);
  });

  it('words', () => {
    expect(when(10 * 60_000, 0)).toBe('in 10 min');
    expect(when(0, 3 * 3_600_000)).toBe('3 h ago');
    expect(clashText({ area: 'social posts', ownerId: 's', owner: 'Social' }).action).toBe(
      'Leave “social posts” to Social',
    );
    expect(describeRequest('  watch my mentions ')).toMatch(/: watch my mentions$/);
  });
});

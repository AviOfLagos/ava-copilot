import { describe, expect, it } from 'vitest';
import { keepRailCollapsed, railCollapsed, railGroups, statusLines } from '../rail';
import type { BrainView } from '../../shared/ipc';

describe('rail', () => {
  it('remembers the fold, and opens unfolded when it cannot tell', () => {
    const kept = new Map<string, string>();
    const storage = {
      getItem: (key: string) => kept.get(key) ?? null,
      setItem: (key: string, value: string) => void kept.set(key, value),
    };
    expect(railCollapsed(storage)).toBe(false);
    keepRailCollapsed(true, storage);
    expect(railCollapsed(storage)).toBe(true);
    expect(
      railCollapsed({
        getItem: () => {
          throw new Error('closed');
        },
      }),
    ).toBe(false);
  });

  it('says how Ava Brain, the browser and WhatsApp are, a closed browser no warning once Ava has a model', () => {
    expect(statusLines(null)).toEqual([{ label: 'Looking for Ava Brain…', tone: 'off' }]);
    const on = {
      state: 'on',
      version: '0.1.0',
      browserOpen: false,
      assistantReady: true,
      whatsapp: 'not_linked',
    } as unknown as BrainView;
    expect(statusLines(on)).toEqual([
      { label: 'Ava Brain 0.1.0', tone: 'ok' },
      { label: 'Browser closed', tone: 'off' },
      { label: 'WhatsApp not linked', tone: 'off' },
    ]);
    expect(statusLines({ ...on, assistantReady: false } as BrainView)[1].tone).toBe('hold');
  });

  it('puts each place in its plain group by its order, Help and Settings at the foot, and drops an empty group', () => {
    const item = (id: string, order: number) => ({ id, title: id, order });
    const { groups, foot } = railGroups([
      item('chat', 0),
      item('today', 5),
      item('people', 30),
      item('keys', 80),
      item('help', 95),
      item('settings', 100),
    ]);
    expect(groups.map(group => [group.title, group.items.map(entry => entry.id)])).toEqual([
      ['Your day', ['chat', 'today']],
      ['What Ava knows', ['people']],
      ['Set up Ava', ['keys']],
    ]);
    // Help and Settings stay at the foot, in sight however short the window
    expect(foot.map(entry => entry.id)).toEqual(['help', 'settings']);
    expect(railGroups([item('chat', 0)]).groups.map(group => group.title)).toEqual(['Your day']);
  });
});

import { describe, expect, it } from 'vitest';
import { HISTORY_MAX, back, moved } from '../history';

describe('the window’s Back', () => {
  it('goes to the page he came from, one at a time, and nowhere when there is none', () => {
    let history = moved([], 'chat', 'help');
    history = moved(history, 'help', 'connections');
    expect(back(history)).toEqual({ to: 'help', history: ['chat'] });
    expect(back(back(history)!.history)).toEqual({ to: 'chat', history: [] });
    expect(back([])).toBeNull();
  });

  it('keeps nothing for staying on a page, and only the newest pages', () => {
    expect(moved(['chat'], 'settings', 'settings')).toEqual(['chat']);
    let history: string[] = [];
    for (let i = 0; i < HISTORY_MAX + 5; i++) history = moved(history, `p${i}`, `p${i + 1}`);
    expect(history).toHaveLength(HISTORY_MAX);
    expect(history.at(-1)).toBe(`p${HISTORY_MAX + 4}`);
  });
});

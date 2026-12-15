import { describe, expect, it } from 'vitest';
import { chosenWorkspace, isNavToggle, keepWorkspace, monogram, railWorkspaces, squareColor } from '../shell/nav';

const key = (key: string, mods: Partial<Record<'metaKey' | 'ctrlKey' | 'shiftKey' | 'altKey', boolean>> = {}) => ({
  key,
  metaKey: false,
  ctrlKey: false,
  shiftKey: false,
  altKey: false,
  ...mods,
});

describe('the shell (direction B)', () => {
  it('folds the tree on ⌘\\ and ⌘B, and on nothing else', () => {
    expect(isNavToggle(key('\\', { metaKey: true }), true)).toBe(true);
    expect(isNavToggle(key('b', { metaKey: true }), true)).toBe(true);
    expect(isNavToggle(key('B', { ctrlKey: true }), false)).toBe(true);
    expect(isNavToggle(key('b'), true)).toBe(false);
    expect(isNavToggle(key('b', { metaKey: true, shiftKey: true }), true)).toBe(false);
    expect(isNavToggle(key('n', { metaKey: true }), true)).toBe(false);
    // Ctrl+B on a Mac moves the caret back; a held key does not repeat the fold
    expect(isNavToggle(key('b', { ctrlKey: true }), true)).toBe(false);
    expect(isNavToggle({ ...key('b', { metaKey: true }), repeat: true }, true)).toBe(false);
  });

  it('keeps the chosen workspace, and forgets it on null', () => {
    const store = new Map<string, string>();
    const storage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
      removeItem: (k: string) => void store.delete(k),
    };
    expect(chosenWorkspace(storage)).toBeNull();
    keepWorkspace('ws-1', storage);
    expect(chosenWorkspace(storage)).toBe('ws-1');
    keepWorkspace(null, storage);
    expect(chosenWorkspace(storage)).toBeNull();
  });

  it('gives a workspace one letter and a colour of its own', () => {
    expect(monogram('Northwind launch')).toBe('N');
    expect(monogram('  émile ')).toBe('É');
    expect(monogram('—')).toBe('•');
    expect(squareColor('ws-1')).toBe(squareColor('ws-1'));
    expect(squareColor('ws-1')).toMatch(/^#[0-9a-f]{6}$/);
  });

  it('lists the default workspace first and picks the chosen one while it exists', () => {
    const list = [
      { id: 'b', name: 'Harbor Café', isDefault: false },
      { id: 'a', name: 'Northwind', isDefault: true },
      { id: 'c', name: 'Garden', isDefault: false },
    ];
    expect(railWorkspaces(list, null).items.map(item => item.id)).toEqual(['a', 'c', 'b']);
    expect(railWorkspaces(list, 'b').current?.id).toBe('b');
    expect(railWorkspaces(list, 'gone').current?.id).toBe('a');
    expect(railWorkspaces([], 'b').current).toBeNull();
  });
});

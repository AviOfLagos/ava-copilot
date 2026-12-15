/**
 * The shell of direction B (desktop/design/samples/b, issue #417): the workspace rail beside the folding tree.
 * Plain helpers, kept apart from React so they are easy to test.
 */

const ON_MAC = typeof navigator !== 'undefined' && /Mac/i.test(navigator.platform || navigator.userAgent);

/**
 * ⌘\ or ⌘B (Ctrl on other systems) folds or unfolds the tree, as in Claude Desktop. On a Mac, Ctrl+B stays the
 * text fields' "back one character", and a held key does not flicker the tree.
 */
export function isNavToggle(
  event: Pick<KeyboardEvent, 'metaKey' | 'ctrlKey' | 'shiftKey' | 'altKey' | 'key'> & { repeat?: boolean },
  mac = ON_MAC,
): boolean {
  if (event.repeat || event.shiftKey || event.altKey) return false;
  if (mac ? !event.metaKey || event.ctrlKey : !event.ctrlKey || event.metaKey) return false;
  return event.key === '\\' || event.key.toLowerCase() === 'b';
}

const WORKSPACE_KEY = 'ava-workspace';

/** The workspace he last opened, or null before he picked one. */
export function chosenWorkspace(storage: Pick<Storage, 'getItem'> = localStorage): string | null {
  try {
    return storage.getItem(WORKSPACE_KEY) || null;
  } catch {
    return null;
  }
}

export function keepWorkspace(
  id: string | null,
  storage: Pick<Storage, 'setItem' | 'removeItem'> = localStorage,
): void {
  try {
    if (id) storage.setItem(WORKSPACE_KEY, id);
    else storage.removeItem(WORKSPACE_KEY);
  } catch {
    // A full or closed storage only forgets the choice
  }
}

/** One or two letters for a workspace's square: "Northwind launch" → "N", "q3" → "Q". */
export function monogram(name: string): string {
  const letter = name.trim().match(/[\p{L}\p{N}]/u)?.[0];
  return (letter ?? '•').toUpperCase();
}

// Muted squares that read on the graphite ground, white letters on each
const SQUARES = ['#3c6e91', '#8a6a3b', '#5e7445', '#7a5a8c', '#3f7f7a', '#8c5050', '#5a6aa0', '#6b6b4a'];

/** A workspace keeps its colour wherever it is shown: picked from its id, not its place in the list. */
export function squareColor(id: string): string {
  let hash = 0;
  for (const char of id) hash = (hash * 31 + char.charCodeAt(0)) | 0;
  return SQUARES[Math.abs(hash) % SQUARES.length];
}

export interface RailWorkspace {
  id: string;
  name: string;
  isDefault: boolean;
}

/**
 * The squares in the rail: his default workspace first, then by name. Picks the shown one: his last choice while it
 * still exists, else the default, else the first.
 */
export function railWorkspaces(
  list: RailWorkspace[],
  chosen: string | null,
): { items: RailWorkspace[]; current: RailWorkspace | null } {
  const items = [...list].sort((a, b) => Number(b.isDefault) - Number(a.isDefault) || a.name.localeCompare(b.name));
  const current = items.find(item => item.id === chosen) ?? items.find(item => item.isDefault) ?? items[0] ?? null;
  return { items, current };
}

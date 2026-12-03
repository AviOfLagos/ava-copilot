import type { DesktopMemoryNote } from '@protocol';

/**
 * Words of the Memory view (docs/desktop-knowledge-memory.md): plain functions, tested.
 */

export type MemoryCategory = NonNullable<DesktopMemoryNote['category']>;

export const CATEGORY_LABEL: Record<MemoryCategory, string> = {
  name: 'Name',
  role: 'Role',
  company: 'Company',
  person: 'Person',
  preference: 'Preference',
  goal: 'Goal or ongoing work',
  other: 'Other',
};

// The groups of the page, in order: him first, then the people around him, how he likes things, what he works on
const GROUPS: { key: string; label: string; categories: (MemoryCategory | null)[] }[] = [
  { key: 'you', label: 'About you', categories: ['name', 'role', 'company'] },
  { key: 'people', label: 'People', categories: ['person'] },
  { key: 'preferences', label: 'Preferences', categories: ['preference'] },
  { key: 'work', label: 'Goals and ongoing work', categories: ['goal'] },
  { key: 'other', label: 'Other', categories: ['other', null] },
];

export interface MemoryGroup {
  key: string;
  label: string;
  items: DesktopMemoryNote[];
}

/**
 * What waits for his OK first (Ava guessed it, or kept it while reading pages or messages), then the rest by group,
 * newest first. Empty groups are left out.
 */
export function groupMemories(notes: readonly DesktopMemoryNote[]): {
  waiting: DesktopMemoryNote[];
  groups: MemoryGroup[];
} {
  const newest = [...notes].sort((a, b) => b.at - a.at);
  const kept = newest.filter(note => note.status === 'active');
  return {
    waiting: newest.filter(note => note.status === 'proposed'),
    groups: GROUPS.map(group => ({
      key: group.key,
      label: group.label,
      items: kept.filter(note => group.categories.includes(note.category)),
    })).filter(group => group.items.length > 0),
  };
}

/** Where a fact is used: everywhere, or in one workspace. */
export function scopeLabel(workspaceId: string | null, workspaces: readonly { id: string; name: string }[]): string {
  if (!workspaceId) return 'Everywhere';
  const workspace = workspaces.find(item => item.id === workspaceId);
  return workspace ? `In ${workspace.name}` : 'In a workspace';
}

/** A note kept before the extension sent its memory: it cannot be edited until it moves in. */
export const isSideNote = (note: Pick<DesktopMemoryNote, 'id'>) => note.id.startsWith('note-');

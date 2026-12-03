import { describe, expect, it } from 'vitest';
import type { DesktopMemoryNote } from '@protocol';
import { groupMemories, isSideNote, scopeLabel } from '../views/memory/memory-text';

const note = (id: string, extra: Partial<DesktopMemoryNote>): DesktopMemoryNote => ({
  id,
  text: id,
  category: 'other',
  workspaceId: null,
  status: 'active',
  at: 1,
  ...extra,
});

describe('the Memory view’s words', () => {
  it('puts what waits for his OK first, then him, people, preferences, work and the rest, newest first', () => {
    const { waiting, groups } = groupMemories([
      note('guess', { status: 'proposed', category: 'person' }),
      note('sam', { category: 'person', at: 2 }),
      note('ada', { category: 'person', at: 5 }),
      note('role', { category: 'role' }),
      note('side', { category: null }),
      note('ship', { category: 'goal' }),
    ]);
    expect(waiting.map(item => item.id)).toEqual(['guess']);
    expect(groups.map(group => [group.label, group.items.map(item => item.id)])).toEqual([
      ['About you', ['role']],
      ['People', ['ada', 'sam']],
      ['Goals and ongoing work', ['ship']],
      ['Other', ['side']],
    ]);
  });

  it('says where a fact is used', () => {
    const workspaces = [{ id: 'ws-1', name: 'Suture' }];
    expect(scopeLabel(null, workspaces)).toBe('Everywhere');
    expect(scopeLabel('ws-1', workspaces)).toBe('In Suture');
    expect(scopeLabel('gone', workspaces)).toBe('In a workspace');
    expect(isSideNote({ id: 'note-3' })).toBe(true);
    expect(isSideNote({ id: 'fact-1' })).toBe(false);
  });
});

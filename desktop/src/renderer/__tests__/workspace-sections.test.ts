import { describe, expect, it } from 'vitest';
import type { DesktopMemoryNote, DesktopTask } from '@protocol';
import { dayWords, fromWords, webLink, memoryHere, taskState, tasksInOrder } from '../views/workspace/sections-text';

// Made-up records only: the repo is public (#422)
const task = (id: string, fields: Partial<DesktopTask> = {}): DesktopTask => ({
  id,
  title: `Task ${id}`,
  notes: '',
  status: 'open',
  doing: false,
  due: null,
  owner: null,
  doneOn: null,
  from: null,
  source: 'import',
  updatedAt: 1,
  pending: false,
  ...fields,
});
const note = (id: string, workspaceId: string | null, status: 'active' | 'proposed', at = 1) =>
  ({ id, text: id, category: 'other', workspaceId, status, at }) as DesktopMemoryNote;

describe('a workspace’s own pages (#422)', () => {
  it('lists open tasks first, the soonest due first, then done, then dropped', () => {
    const list = tasksInOrder([
      task('done', { status: 'done' }),
      task('later', { due: '2026-12-20' }),
      task('dropped', { status: 'dropped' }),
      task('nodate', { updatedAt: 5 }),
      task('soon', { due: '2026-12-16' }),
    ]);
    expect(list.map(item => item.id)).toEqual(['soon', 'later', 'nodate', 'done', 'dropped']);
  });

  it('says a task’s state in a word', () => {
    expect(taskState({ status: 'open', doing: true })).toBe('Doing');
    expect(taskState({ status: 'open', doing: false })).toBe('Open');
    expect(taskState({ status: 'dropped', doing: false })).toBe('Dropped');
  });

  it('puts what waits for his OK first, then what is kept here, then everywhere; never another workspace’s', () => {
    const notes = [
      note('here', 'w1', 'active', 2),
      note('other', 'w2', 'active'),
      note('ask-here', 'w1', 'proposed'),
      note('ask-everywhere', null, 'proposed', 3),
      note('ask-other', 'w2', 'proposed'),
      note('everywhere', null, 'active'),
    ];
    const shown = memoryHere(notes, 'w1');
    expect(shown.waiting.map(item => item.id)).toEqual(['ask-everywhere', 'ask-here']);
    expect(shown.here.map(item => item.id)).toEqual(['here']);
    expect(shown.everywhere.map(item => item.id)).toEqual(['everywhere']);
  });

  it('writes days and where knowledge came from', () => {
    const now = Date.parse('2026-12-15T12:00:00');
    expect(dayWords(Date.parse('2026-12-04T10:00:00'), now)).toBe('Dec 4');
    expect(dayWords(Date.parse('2025-11-04T10:00:00'), now)).toBe('Nov 4, 2025');
    expect(fromWords('meeting')).toBe('Meeting');
    expect(fromWords(null)).toBe('Other');
  });

  it('links only web addresses (security review)', () => {
    expect(webLink('https://example.com/brief')).toBe('https://example.com/brief');
    expect(webLink('javascript:alert(1)')).toBeNull();
    expect(webLink('file:///etc/hosts')).toBeNull();
    expect(webLink('not a url')).toBeNull();
  });
});

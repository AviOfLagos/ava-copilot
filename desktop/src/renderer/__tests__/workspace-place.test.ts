import { describe, expect, it } from 'vitest';
import type { MirrorOffer, MirrorPlaceItem, MirrorWorkspace } from '@protocol';
import { generalCount, generalRows, itemsOf, offersFor, shownWorkspace, statsOf } from '../views/workspace/place-text';
import { railItems } from '../rail';

// Sample data only
const item = (id: string, kind: MirrorPlaceItem['kind'] = 'task', setBy: MirrorPlaceItem['setBy'] = null) => ({
  kind,
  id,
  title: `Item ${id}`,
  setBy,
});
const workspace = (id: string, name: string, isDefault = false, items: MirrorPlaceItem[] = []): MirrorWorkspace => ({
  id,
  name,
  about: '',
  keywords: [],
  accounts: {},
  isDefault,
  counts: { task: 2, thread: 1, meeting: 0, kb: 5 },
  items,
});
const offer = (
  id: string,
  workspaceId: string,
  refs: { id: string; from?: string | null }[],
  createdAt = 1,
): MirrorOffer => ({
  id,
  kind: 'guess',
  workspaceId,
  workspaceName: workspaceId === 'w1' ? 'Northwind launch' : 'Harbor Café',
  items: refs.map(ref => ({ kind: 'task', id: ref.id, title: `Item ${ref.id}`, fromWorkspaceId: ref.from ?? null })),
  createdAt,
});

describe('General', () => {
  it('lists what is in no workspace, with Ava’s guess where an offer has one', () => {
    const rows = generalRows({
      workspaces: [],
      unplaced: [item('a'), item('b')],
      offers: [offer('o1', 'w1', [{ id: 'a' }])],
    });
    expect(rows).toEqual([
      {
        kind: 'task',
        id: 'a',
        title: 'Item a',
        guess: { workspaceId: 'w1', workspaceName: 'Northwind launch', offerId: 'o1' },
      },
      { kind: 'task', id: 'b', title: 'Item b', guess: null },
    ]);
  });

  it('never guesses for a thing he placed himself', () => {
    const rows = generalRows({
      workspaces: [],
      unplaced: [item('a', 'task', 'avi')],
      offers: [offer('o1', 'w1', [{ id: 'a' }])],
    });
    expect(rows[0].guess).toBeNull();
  });

  it('adds offered things past the shown list, but not things that sit in another workspace', () => {
    const rows = generalRows({
      workspaces: [],
      unplaced: [],
      offers: [offer('o1', 'w1', [{ id: 'late' }, { id: 'elsewhere', from: 'w2' }])],
    });
    expect(rows.map(row => row.id)).toEqual(['late']);
  });

  it('takes the newest offer when two guess', () => {
    const rows = generalRows({
      workspaces: [],
      unplaced: [item('a')],
      offers: [offer('old', 'w1', [{ id: 'a' }], 1), offer('new', 'w2', [{ id: 'a' }], 2)],
    });
    expect(rows[0].guess?.workspaceName).toBe('Harbor Café');
  });

  it('counts each thing once: what is in no workspace, and offered things from another workspace', () => {
    const offers = [offer('o1', 'w1', [{ id: 'a' }]), offer('o2', 'w1', [{ id: 'x', from: 'w2' }])];
    const w2 = workspace('w2', 'Harbor Café', false, [item('x')]);
    expect(generalCount({ workspaces: [w2], unplaced: [item('a')], unplacedCount: 3, offers })).toBe(4);
  });

  it('drops an offered thing he has since moved himself', () => {
    const w1 = workspace('w1', 'Northwind launch', true, [item('a')]);
    const offers = [offer('o1', 'w1', [{ id: 'a' }, { id: 'b' }])];
    expect(generalRows({ workspaces: [w1], unplaced: [item('b')], offers }).map(row => row.id)).toEqual(['b']);
    expect(
      offersFor({ workspaces: [w1], unplaced: [item('b')], offers }, 'w1')[0].items.map(entry => entry.id),
    ).toEqual(['b']);
    expect(generalCount({ workspaces: [w1], unplaced: [item('b')], unplacedCount: 1, offers })).toBe(1);
  });
});

describe('a workspace overview', () => {
  const w1 = workspace('w1', 'Northwind launch', true, [item('t', 'task'), item('m', 'meeting')]);
  const w2 = workspace('w2', 'Harbor Café');

  it('shows the chosen workspace, else the default, else the first', () => {
    expect(shownWorkspace({ workspaces: [w2, w1] }, 'w2')?.id).toBe('w2');
    expect(shownWorkspace({ workspaces: [w2, w1] }, 'gone')?.id).toBe('w1');
    expect(shownWorkspace({ workspaces: [w2] }, null)?.id).toBe('w2');
    expect(shownWorkspace({ workspaces: [] }, null)).toBeNull();
  });

  it('lists its things by kind, its numbers, and only the offers for it', () => {
    expect(itemsOf(w1, 'meeting').map(entry => entry.id)).toEqual(['m']);
    expect(statsOf(w1)).toEqual([
      { label: 'chat', value: 1 },
      { label: 'open tasks', value: 2 },
      { label: 'meetings', value: 0 },
      { label: 'sources', value: 5 },
    ]);
    const offers = [
      offer('o1', 'w1', [{ id: 'a' }], 1),
      offer('o2', 'w2', [{ id: 'b' }]),
      offer('o3', 'w1', [{ id: 'c' }], 3),
    ];
    expect(offersFor({ workspaces: [], unplaced: [], offers }, 'w1').map(entry => entry.id)).toEqual(['o3', 'o1']);
  });

  it('keeps the overview and General out of the tree', async () => {
    await import('../views/register');
    const ids = railItems().map(entry => entry.id);
    // The list of workspaces is in Settings, and the rail's + opens it there
    expect(ids).not.toContain('workspaces');
    expect(ids).not.toContain('workspace');
    expect(ids).not.toContain('general');
  });
});

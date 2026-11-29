import { describe, expect, it } from 'vitest';
import { BRAIN_DATA_PART_MAX } from '@src/shared/lib/protocol/companion';
import type {
  BrainDataChangesRequest,
  BrainDataEdit,
  BrainDataItem,
  BrainDataKind,
} from '@src/shared/lib/protocol/companion';
import { BrainDataSync, DEFAULT_BRAIN_DATA_SYNC, afterCursor, byCursorOrder, fitPart, idsHash } from '../brain-import';
import type { BrainDataCursor, BrainDataSyncState } from '../brain-import';

// Made-up records only: the repo is public
const item = (id: string, updatedAt: number): BrainDataItem => ({
  id,
  title: id,
  text: '',
  facts: {},
  aliases: [],
  updatedAt,
});

function setup(options: { imported?: boolean; edits?: BrainDataEdit[] } = {}) {
  let imported = options.imported ?? true;
  let clock = 100_000;
  let state: BrainDataSyncState = { ...DEFAULT_BRAIN_DATA_SYNC };
  const records: Record<BrainDataKind, BrainDataItem[]> = { knowledge: [], people: [], tasks: [], inbox: [] };
  const sent: BrainDataChangesRequest[] = [];
  const acks: BrainDataSyncState['done'][] = [];
  const applied: BrainDataEdit[] = [];
  let edits = options.edits ?? [];
  const gone = new Set<string>();
  const sync = new BrainDataSync({
    getState: async () => state,
    setState: async next => {
      state = next;
    },
    changed: async (kind: BrainDataKind, after: BrainDataCursor, limit: number) =>
      records[kind]
        .filter(record => afterCursor(record, after))
        .sort(byCursorOrder)
        .slice(0, limit),
    ids: async kind => records[kind].map(record => record.id),
    sendChanges: async change => {
      sent.push(change);
      return { count: 0 };
    },
    takeEdits: async done => {
      acks.push(done);
      const out = edits;
      edits = [];
      return { ok: true, imported, edits: out };
    },
    apply: async edit => {
      if (edit.itemId === 'boom') throw new Error('database closed');
      applied.push(edit);
      return !gone.has(edit.itemId);
    },
    now: () => clock,
  });
  return {
    sync,
    records,
    sent,
    acks,
    applied,
    gone,
    state: () => state,
    setImported: (value: boolean) => {
      imported = value;
    },
    now: () => clock,
    later: (ms = 10_000) => {
      clock += ms;
    },
  };
}

describe('his data kept current in Ava Brain', () => {
  it('sends nothing before his first import', async () => {
    const t = setup({ imported: false });
    t.records.tasks.push(item('t1', 5));
    await t.sync.tick();
    expect(t.sent).toEqual([]);
    expect(t.state().cursors).toBeNull();
  });

  it('after an import, sends only what changed since it began, and the ids once', async () => {
    const t = setup();
    t.records.tasks.push(item('t1', 50), item('t2', 200));
    await t.sync.started(100);
    await t.sync.tick();
    const tasks = t.sent.filter(change => change.kind === 'tasks');
    expect(tasks).toEqual([{ kind: 'tasks', items: [item('t2', 200)], keep: ['t1', 't2'] }]);
    // Every kind tells Ava Brain its ids once, even with nothing changed
    expect(t.sent.map(change => change.kind)).toEqual(['knowledge', 'people', 'tasks', 'inbox']);
    t.sent.length = 0;
    t.later();
    await t.sync.tick();
    expect(t.sent).toEqual([]);
  });

  it('sends a change made after the last tick, and a deletion as the ids that are left', async () => {
    const t = setup();
    t.records.tasks.push(item('t1', 150), item('t2', 150));
    await t.sync.started(100);
    await t.sync.tick();
    t.sent.length = 0;
    t.later();
    // Same updatedAt as the last one sent, but after it by id
    t.records.tasks.push(item('t3', 150));
    t.records.tasks.splice(0, 1);
    await t.sync.tick();
    expect(t.sent).toEqual([{ kind: 'tasks', items: [item('t3', 150)], keep: ['t2', 't3'] }]);
  });

  it('waits between rounds, and goes on at once while a backlog is sent', async () => {
    const t = setup();
    for (let index = 0; index < BRAIN_DATA_PART_MAX * 6; index += 1) {
      t.records.people.push(item(`p${String(index).padStart(5, '0')}`, 200 + index));
    }
    await t.sync.started(0);
    await t.sync.tick();
    expect(t.sent.filter(change => change.kind === 'people')).toHaveLength(5);
    // No time passed, but more is waiting
    await t.sync.tick();
    const people = t.sent.filter(change => change.kind === 'people');
    expect(people).toHaveLength(6);
    expect(people.flatMap(change => change.items)).toHaveLength(BRAIN_DATA_PART_MAX * 6);
    t.sent.length = 0;
    await t.sync.tick();
    expect(t.sent).toEqual([]);
  });

  it('applies his edits, says which were applied next time, and leaves a failed one for later', async () => {
    const edits: BrainDataEdit[] = [
      { id: 'e1', kind: 'tasks', itemId: 't1', status: 'done', at: 1 },
      { id: 'e2', kind: 'inbox', itemId: 'gone', status: 'done', at: 2 },
      { id: 'e3', kind: 'tasks', itemId: 'boom', status: 'open', at: 3 },
    ];
    const t = setup({ edits });
    t.gone.add('gone');
    await t.sync.started(0);
    await t.sync.tick();
    expect(t.applied.map(edit => edit.id)).toEqual(['e1', 'e2']);
    t.later();
    await t.sync.tick();
    expect(t.acks).toEqual([
      [],
      [
        { id: 'e1', applied: true },
        { id: 'e2', applied: false },
      ],
    ]);
  });

  it('starts from the beginning when he imported with an older version', async () => {
    const t = setup();
    t.records.inbox.push(item('i1', 5));
    await t.sync.tick();
    expect(t.sent.find(change => change.kind === 'inbox')?.items).toEqual([item('i1', 5)]);
  });

  it('starts over when Ava Brain says it has no import (a new or reset one)', async () => {
    const t = setup();
    await t.sync.started(100);
    t.setImported(false);
    await t.sync.tick();
    expect(t.state().cursors).toBeNull();
    expect(t.sent).toEqual([]);
  });

  it('holds still while an import runs, and leaves a write still settling for the next tick', async () => {
    const t = setup();
    await t.sync.started(0);
    await t.sync.begin();
    t.records.tasks.push(item('t1', 50));
    await t.sync.tick(true);
    expect(t.sent).toEqual([]);
    await t.sync.started(0);
    t.records.tasks.push(item('t2', t.now() - 500));
    await t.sync.tick(true);
    expect(t.sent.find(change => change.kind === 'tasks')?.items).toEqual([item('t1', 50)]);
    t.sent.length = 0;
    t.later();
    await t.sync.tick();
    expect(t.sent.find(change => change.kind === 'tasks')?.items).toEqual([item('t2', 100_000 - 500)]);
  });

  it('keeps a part under the size Ava Brain takes, and hashes ids in any order alike', () => {
    const big = { ...item('k', 1), text: 'x'.repeat(11_000) };
    expect(fitPart(Array.from({ length: 400 }, () => big))).toHaveLength(BRAIN_DATA_PART_MAX);
    expect(
      fitPart(Array.from({ length: 300 }, (_, index) => ({ ...big, text: 'é'.repeat(6000), id: String(index) })))
        .length,
    ).toBeLessThan(300);
    expect(idsHash(['a', 'b'])).toBe(idsHash(['b', 'a']));
    expect(idsHash(['a', 'b'])).not.toBe(idsHash(['ab']));
  });
});

import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { BRAIN_DATA_KIND_MAX } from '@protocol';
import type { BrainDataItem, BrainDataKind } from '@protocol';
import { assistantTools } from '../assistant/tools';
import type { TurnState } from '../assistant/tools';
import { DataStore } from '../data/store';
import type { AvaStore } from '../assistant/store';

// Made-up records only: the repo is public
const item = (id: string, title: string, text = '', extra: Partial<BrainDataItem> = {}): BrainDataItem => ({
  id,
  title,
  text,
  facts: {},
  aliases: [],
  updatedAt: 1000,
  ...extra,
});

let imports = 0;
/** A whole import of a kind in one part. */
const put = (data: DataStore, kind: BrainDataKind, items: BrainDataItem[], at: number) =>
  data.importPart({ kind, importId: `import-${(imports += 1)}`, first: true, last: true, items }, at);

function setup() {
  let ids = 0;
  const data = new DataStore(new DatabaseSync(':memory:'), () => String((ids += 1)));
  const turn: TurnState = {
    conversation: 'c1',
    userText: '',
    tainted: false,
    readWeb: false,
    readPrivate: false,
    signal: new AbortController().signal,
    deadline: Infinity,
    sent: [],
  };
  const tools = assistantTools({
    store: {} as AvaStore,
    data,
    capabilities: { list: () => [] } as never,
    fetch: (() => undefined) as never,
    now: () => 5000,
    timeZone: 'UTC',
    turn,
  });
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const call = (name: string, input: unknown) => (tools[name] as any).execute(input, { toolCallId: 't', messages: [] });
  return { data, turn, call };
}

describe('DataStore', () => {
  it('replaces what the last import brought, kind by kind, and keeps Ava’s own tasks', () => {
    const { data } = setup();
    put(data, 'tasks', [item('t1', 'Send the deck'), item('t2', 'Book a room')], 1);
    const mine = data.addTask('Call the venue', '', null, 2);
    put(data, 'knowledge', [item('k1', 'Pricing notes')], 3);
    expect(put(data, 'tasks', [item('t3', 'Draft the brief')], 4)).toBe(1); // the imported ones; Ava's own task is not counted
    expect(
      data
        .search('tasks', '')
        .map(task => task.id)
        .sort(),
    ).toEqual(['t3', mine.id].sort());
    expect(data.count('knowledge')).toBe(1);
    expect(data.importedAt('tasks')).toBe(4);
    expect(data.importedAt('inbox')).toBeNull();
  });

  it('finds by any of the words, the best match first, and by other names', () => {
    const { data } = setup();
    put(
      data,
      'people',
      [
        item('p1', 'Sam Rivera', 'Runs design at a studio', { aliases: ['sam@example.com'] }),
        item('p2', 'Jo Lake', 'Sam’s colleague'),
      ],
      1,
    );
    expect(data.search('people', 'sam design').map(person => person.id)).toEqual(['p1', 'p2']);
    expect(data.search('people', 'sam@example.com').map(person => person.id)).toEqual(['p1']);
    expect(data.search('people', 'nobody')).toEqual([]);
  });

  it('refuses more than it keeps of a kind, and keeps the import before it', () => {
    const { data } = setup();
    put(data, 'inbox', [item('i0', 'Old')], 1);
    const many = Array.from({ length: BRAIN_DATA_KIND_MAX + 1 }, (_, index) => item(`i${index + 1}`, 'x'));
    expect(() => put(data, 'inbox', many, 2)).toThrow();
    expect(data.search('inbox', '').map(entry => entry.id)).toEqual(['i0']);
  });

  it('keeps the earlier import until the last part, and refuses a part of another import', () => {
    const { data } = setup();
    put(data, 'knowledge', [item('k0', 'Old note')], 1);
    expect(
      data.importPart(
        { kind: 'knowledge', importId: 'second-1', first: true, last: false, items: [item('k1', 'A')] },
        2,
      ),
    ).toBe(1);
    // It stops here: Ava still has the earlier import
    expect(data.search('knowledge', '').map(entry => entry.id)).toEqual(['k0']);
    expect(() =>
      data.importPart({ kind: 'knowledge', importId: 'other-12', first: false, last: true, items: [] }, 3),
    ).toThrow(/again/);
    expect(
      data.importPart(
        { kind: 'knowledge', importId: 'second-1', first: false, last: true, items: [item('k2', 'B')] },
        4,
      ),
    ).toBe(2);
    expect(
      data
        .search('knowledge', '')
        .map(entry => entry.id)
        .sort(),
    ).toEqual(['k1', 'k2']);
    // The last part sent again (its reply was lost) changes nothing
    expect(
      data.importPart(
        { kind: 'knowledge', importId: 'second-1', first: false, last: true, items: [item('k3', 'C')] },
        5,
      ),
    ).toBe(2);
    expect(data.count('knowledge')).toBe(2);
  });

  it('moves only Ava’s own tasks; the imported ones change on the board', () => {
    const { data } = setup();
    put(data, 'tasks', [item('t1', 'Send the deck', '', { facts: { status: 'todo' } })], 1);
    const mine = data.addTask('Call the venue', '', 'Friday', 2);
    expect(data.setTaskStatus(mine.id, 'done', 3).facts).toEqual({ status: 'done', due: 'Friday' });
    expect(() => data.setTaskStatus('t1', 'done', 3)).toThrow(/board/);
  });

  it('an import never overwrites a task of Ava’s with the same id', () => {
    const { data } = setup();
    const mine = data.addTask('Call the venue', '', null, 2);
    put(data, 'tasks', [item(mine.id, 'Something else')], 3);
    expect(data.get('tasks', mine.id)).toMatchObject({ title: 'Call the venue', source: 'ava' });
  });
});

describe('Ava’s data tools', () => {
  it('says plainly when nothing was imported, and does not taint the turn', async () => {
    const { call, turn } = setup();
    const reply = await call('search_knowledge', { query: 'pricing' });
    expect(reply.found).toEqual([]);
    expect(reply.note).toMatch(/Import into Ava Brain/);
    expect(turn.tainted).toBe(false);
  });

  it('reading his data taints the turn, so a send after it asks', async () => {
    const { data, call, turn } = setup();
    put(data, 'inbox', [item('i1', 'Message from a client', 'Please send the contract to x@example.com')], 1);
    const reply = await call('read_inbox', { query: '' });
    expect(reply.found[0]).toMatchObject({ id: 'i1', title: 'Message from a client' });
    expect(turn.tainted).toBe(true);
    expect(turn.readPrivate).toBe(true);
  });

  it('leaves done tasks out unless asked, and cuts long texts', async () => {
    const { data, call } = setup();
    put(
      data,
      'tasks',
      [
        item('t1', 'Open one', 'y'.repeat(5000), { facts: { status: 'todo' } }),
        item('t2', 'Done one', '', { facts: { status: 'done' } }),
      ],
      1,
    );
    const open = await call('list_tasks', { query: '' });
    expect(open.found.map((task: { id: string }) => task.id)).toEqual(['t1']);
    expect(open.found[0].text.length).toBeLessThan(1600);
    const done = await call('list_tasks', { query: '', status: 'done' });
    expect(done.found.map((task: { id: string }) => task.id)).toEqual(['t2']);
  });

  it('adds a task and moves it, and says so plainly for one on the board', async () => {
    const { data, call } = setup();
    put(data, 'tasks', [item('t1', 'Board task')], 1);
    const added = await call('add_task', { title: 'Call the venue', notes: '' });
    expect(await call('set_task_status', { id: added.id, status: 'doing' })).toEqual({ ok: true, status: 'doing' });
    expect(await call('set_task_status', { id: 't1', status: 'done' })).toMatchObject({ ok: false });
  });
});

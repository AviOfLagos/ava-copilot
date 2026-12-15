import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import type { BrainDataItem, BrainDataKind, BrainMeeting, WorkspacesChange } from '@protocol';
import { DataStore, PLACE_GRACE_MS, inWorkspace } from '../data/store';
import { moveItem } from '../data/views';
import { MeetingStore } from '../meetings/store';

// Made-up records only: the repo is public (#429)
const item = (id: string, workspaceIds?: string[], updatedAt = 1000): BrainDataItem => ({
  id,
  title: `Item ${id}`,
  text: '',
  facts: {},
  aliases: [],
  updatedAt,
  ...(workspaceIds ? { workspaceIds } : {}),
});

let imports = 0;
const importAll = (data: DataStore, kind: BrainDataKind, items: BrainDataItem[]) =>
  data.importPart({ kind, importId: `import-${(imports += 1)}`, first: true, last: true, items }, 1);

const meeting = (id: string, startedAt: number, fields: Partial<BrainMeeting> = {}): BrainMeeting => ({
  id,
  title: `Meeting ${id}`,
  platform: 'meet',
  url: 'https://meet.example.com/abc',
  startedAt,
  endedAt: null,
  status: 'done',
  source: 'captions',
  workspace: null,
  topic: null,
  tldr: [],
  summary: '',
  decisions: [],
  openQuestions: [],
  participants: [],
  actions: [],
  callTasks: [],
  followUps: [],
  error: null,
  transcript: '',
  transcriptChars: 0,
  ...fields,
});

const ids = (items: { id: string }[]) => items.map(entry => entry.id).sort();

describe('people, tasks and knowledge in a workspace (#429)', () => {
  it('opens a database from before the change with everything in General', () => {
    const db = new DatabaseSync(':memory:');
    // The table as it was: no workspaces column
    db.exec(`
      CREATE TABLE data_items (
        kind TEXT NOT NULL, id TEXT NOT NULL, source TEXT NOT NULL, title TEXT NOT NULL, text TEXT NOT NULL,
        facts TEXT NOT NULL, aliases TEXT NOT NULL, updated_at INTEGER NOT NULL, PRIMARY KEY (kind, id));
      INSERT INTO data_items VALUES ('people', 'p1', 'import', 'Sam Lee', '', '{}', '[]', 1);
      INSERT INTO data_items VALUES ('tasks', 'ava-1', 'ava', 'Call the venue', '', '{"workspaceId":"w2","status":"todo"}', '[]', 1);
    `);
    const data = new DataStore(db);
    expect(data.list('people').map(entry => entry.workspaceIds)).toEqual([[]]);
    expect(data.list('people').filter(entry => inWorkspace(entry, null))).toHaveLength(1);
    // Ava's own task for a group's workspace keeps that place
    expect(data.get('tasks', 'ava-1')?.workspaceIds).toEqual(['w2']);
  });

  it('keeps where the extension says each thing is, and filters by it', () => {
    const data = new DataStore(new DatabaseSync(':memory:'));
    importAll(data, 'people', [item('p1', ['w1', 'w2']), item('p2', ['w2']), item('p3')]);
    const people = data.list('people');
    expect(ids(people.filter(entry => inWorkspace(entry, 'w2')))).toEqual(['p1', 'p2']);
    expect(ids(people.filter(entry => inWorkspace(entry, null)))).toEqual(['p3']);
    expect(ids(people.filter(entry => inWorkspace(entry, undefined)))).toEqual(['p1', 'p2', 'p3']);
    data.applyChanges({ kind: 'people', items: [item('p3', ['w1'], 2000)], keep: null }, 5);
    expect(data.get('people', 'p3')?.workspaceIds).toEqual(['w1']);
  });

  it('moves a task: it shows there at once, the browser is asked too, and its newer copy takes over', () => {
    const data = new DataStore(new DatabaseSync(':memory:'));
    importAll(data, 'tasks', [item('t1', ['w1'])]);
    const queued: WorkspacesChange[] = [];
    const moved = moveItem(
      { store: data, queue: change => queued.push(change) },
      { kind: 'tasks', id: 't1', to: 'w2' },
      50,
    );
    expect(moved).toEqual({ workspaceIds: ['w2'], handedOver: true });
    expect(queued).toEqual([{ kind: 'item-move', ref: { kind: 'task', id: 't1' }, from: 'w1', to: 'w2' }]);
    // A copy from before the move does not undo it
    data.applyChanges({ kind: 'tasks', items: [item('t1', ['w1'], 40)], keep: null }, 60);
    expect(data.get('tasks', 't1')?.workspaceIds).toEqual(['w2']);
    // The browser's copy after the move is the one that stands (here he moved it again there)
    data.applyChanges({ kind: 'tasks', items: [item('t1', ['w3'], 70)], keep: null }, 80);
    expect(data.get('tasks', 't1')?.workspaceIds).toEqual(['w3']);
  });

  it('tells the browser where its own copy has the thing, whatever he did here since (review)', () => {
    const data = new DataStore(new DatabaseSync(':memory:'));
    importAll(data, 'tasks', [item('t1', ['w1'])]);
    const queued: WorkspacesChange[] = [];
    const queue = (change: WorkspacesChange) => queued.push(change);
    moveItem({ store: data, queue }, { kind: 'tasks', id: 't1', to: null }, 50);
    moveItem({ store: data, queue }, { kind: 'tasks', id: 't1', to: 'w3' }, 60);
    expect(queued).toEqual([{ kind: 'item-move', ref: { kind: 'task', id: 't1' }, from: 'w1', to: 'w3' }]);
  });

  it('keeps a handed move through his own status edit, and gives way once the browser had time (review)', () => {
    const data = new DataStore(new DatabaseSync(':memory:'));
    importAll(data, 'tasks', [item('t1', ['w1'], 10)]);
    moveItem({ store: data, queue: () => undefined }, { kind: 'tasks', id: 't1', to: 'w2' }, 50);
    data.requestEdit({ kind: 'tasks', status: 'done' }, 't1', 70);
    data.applyChanges({ kind: 'tasks', items: [item('t1', ['w1'], 10)], keep: null }, 80);
    expect(data.get('tasks', 't1')?.workspaceIds).toEqual(['w2']);
    // The browser refused it: after the grace, its copy stands
    data.applyChanges({ kind: 'tasks', items: [item('t1', ['w1'], 10)], keep: null }, 50 + PLACE_GRACE_MS);
    expect(data.get('tasks', 't1')?.workspaceIds).toEqual(['w1']);
  });

  it('runs the old-task backfill once, so a task he moved to General stays there (review)', () => {
    const db = new DatabaseSync(':memory:');
    const data = new DataStore(db);
    const task = data.addTask('Call the venue', '', null, 1, { workspaceId: 'w2' });
    moveItem({ store: data }, { kind: 'tasks', id: task.id, to: null }, 5);
    expect(new DataStore(db).get('tasks', task.id)?.workspaceIds).toEqual([]);
  });

  it('keeps a person he moved, and a move back to General, in Ava Brain: the browser has no such move', () => {
    const data = new DataStore(new DatabaseSync(':memory:'));
    importAll(data, 'people', [item('p1', ['w1'])]);
    importAll(data, 'knowledge', [item('k1', ['w1'])]);
    const queued: WorkspacesChange[] = [];
    const queue = (change: WorkspacesChange) => queued.push(change);
    expect(moveItem({ store: data, queue }, { kind: 'people', id: 'p1', to: 'w2' }, 50).handedOver).toBe(false);
    expect(moveItem({ store: data, queue }, { kind: 'knowledge', id: 'k1', to: null }, 50).handedOver).toBe(false);
    expect(queued).toEqual([]);
    data.applyChanges({ kind: 'people', items: [item('p1', ['w1'], 90)], keep: null }, 95);
    data.applyChanges({ kind: 'knowledge', items: [item('k1', ['w1'], 90)], keep: null }, 95);
    expect(data.get('people', 'p1')?.workspaceIds).toEqual(['w2']);
    expect(data.get('knowledge', 'k1')?.workspaceIds).toEqual([]);
  });

  it('moves Ava’s own task by itself, with nothing for the browser', () => {
    const data = new DataStore(new DatabaseSync(':memory:'));
    const task = data.addTask('Call the venue', '', null, 1);
    const queued: WorkspacesChange[] = [];
    expect(
      moveItem({ store: data, queue: change => queued.push(change) }, { kind: 'tasks', id: task.id, to: 'w1' }, 5),
    ).toEqual({ workspaceIds: ['w1'], handedOver: false });
    expect(queued).toEqual([]);
  });

  it('says so when the thing is gone', () => {
    const data = new DataStore(new DatabaseSync(':memory:'));
    expect(() => moveItem({ store: data }, { kind: 'people', id: 'nobody', to: 'w1' }, 5)).toThrow(/not in Ava Brain/);
  });
});

describe('meetings in a workspace (#429)', () => {
  const names: Record<string, string> = { 'northwind launch': 'w1' };
  const resolve = (name: string) => names[name.trim().toLowerCase()] ?? null;

  it('keeps the id beside the name, and finds the id from the name for an older meeting', () => {
    const store = new MeetingStore(new DatabaseSync(':memory:'), resolve);
    store.applyChanges(
      {
        meetings: [
          meeting('m1', 1, { workspace: 'Northwind launch', workspaceId: 'w1' }),
          meeting('m2', 2, { workspace: 'Northwind Launch' }),
          meeting('m3', 3, { workspace: 'Gone workspace' }),
          meeting('m4', 4),
        ],
        keep: null,
      },
      10,
    );
    expect(ids(store.search('', 50, 'w1').meetings)).toEqual(['m1', 'm2']);
    expect(ids(store.search('', 50, null).meetings)).toEqual(['m3', 'm4']);
    expect(store.search('', 50).matched).toBe(4);
    // The name stays readable
    expect(store.get('m2')).toMatchObject({ workspace: 'Northwind Launch', workspaceId: 'w1' });
  });

  it('gives an old meeting its id once the workspaces arrive, and moves one', () => {
    const db = new DatabaseSync(':memory:');
    // The table as it was: no workspace columns, a meeting with only its workspace's name
    db.exec(`
      CREATE TABLE meetings (id TEXT PRIMARY KEY, started_at INTEGER NOT NULL, body TEXT NOT NULL, entry TEXT NOT NULL,
        haystack TEXT NOT NULL, plain TEXT NOT NULL, received_at INTEGER NOT NULL);
    `);
    const old = meeting('m1', 1, { workspace: 'Northwind launch' });
    db.prepare("INSERT INTO meetings VALUES ('m1', 1, ?, ?, '', '', 1)").run(
      JSON.stringify(old),
      JSON.stringify({
        id: 'm1',
        title: 'Meeting m1',
        platform: 'meet',
        startedAt: 1,
        endedAt: null,
        status: 'done',
        workspace: 'Northwind launch',
        snippet: '',
        actions: 0,
      }),
    );
    let known = false;
    const store = new MeetingStore(db, name => (known ? resolve(name) : null));
    expect(ids(store.search('', 50, null).meetings)).toEqual(['m1']);
    known = true;
    expect(ids(store.search('', 50, 'w1').meetings)).toEqual(['m1']);

    const queued: WorkspacesChange[] = [];
    const data = new DataStore(db);
    const moved = moveItem(
      { store: data, meetings: store, queue: change => queued.push(change) },
      { kind: 'meetings', id: 'm1', to: 'w2' },
      20,
    );
    expect(moved).toEqual({ workspaceIds: ['w2'], handedOver: true });
    expect(queued).toEqual([{ kind: 'item-move', ref: { kind: 'meeting', id: 'm1' }, from: 'w1', to: 'w2' }]);
    expect(store.search('', 50, 'w2').meetings[0]).toMatchObject({ id: 'm1', workspaceId: 'w2' });
    // The browser sends it where he put it: the place has nothing left to do
    store.applyChanges({ meetings: [meeting('m1', 1, { workspace: 'Harbor', workspaceId: 'w2' })], keep: null }, 30);
    expect(db.prepare('SELECT COUNT(*) AS n FROM meetings_places').get()).toEqual({ n: 0 });
  });
});

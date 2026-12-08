import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import {
  DESKTOP_WORK_ROUTES,
  desktopInboxViewReplySchema,
  desktopPeopleReplySchema,
  desktopTasksReplySchema,
} from '@protocol';
import type { BrainDataItem, BrainDataKind } from '@protocol';
import { DataStore, editedFacts } from '../data/store';
import { personView, taskView, workViewRoutes } from '../data/views';
import type { RouteContext } from '../http/server';

// Made-up records only: the repo is public
const item = (id: string, title: string, facts: Record<string, string> = {}, updatedAt = 1000): BrainDataItem => ({
  id,
  title,
  text: '',
  facts,
  aliases: [],
  updatedAt,
});

let imports = 0;
const importAll = (data: DataStore, kind: BrainDataKind, items: BrainDataItem[]) =>
  data.importPart({ kind, importId: `import-${(imports += 1)}`, first: true, last: true, items }, 1);

function setup() {
  let ids = 0;
  const data = new DataStore(new DatabaseSync(':memory:'), () => String((ids += 1)));
  return { data };
}

describe('his data kept current', () => {
  it('writes what changed, removes what the extension no longer has, and leaves Ava’s own tasks', () => {
    const { data } = setup();
    importAll(data, 'tasks', [item('t1', 'Send the deck'), item('t2', 'Book a room')]);
    const mine = data.addTask('Call the venue', '', null, 2);
    expect(
      data.applyChanges({ kind: 'tasks', items: [item('t1', 'Send the new deck', {}, 2000)], keep: null }, 5),
    ).toBe(2);
    expect(data.get('tasks', 't1')?.title).toBe('Send the new deck');
    // An id that is Ava's own is never written over by the extension
    data.applyChanges({ kind: 'tasks', items: [item(mine.id, 'Not hers')], keep: null }, 5);
    expect(data.get('tasks', mine.id)).toMatchObject({ title: 'Call the venue', source: 'ava' });
    // t2 was deleted in the extension
    expect(data.applyChanges({ kind: 'tasks', items: [], keep: ['t1'] }, 6)).toBe(1);
    expect(data.get('tasks', 't2')).toBeNull();
    expect(data.get('tasks', mine.id)).not.toBeNull();
  });

  it('shows his edit at once, hands it to the extension, and drops it once applied', () => {
    const { data } = setup();
    importAll(data, 'tasks', [item('t1', 'Send the deck', { status: 'todo' })]);
    expect(data.takeEdits([], 1)).toEqual({ imported: true, edits: [] });
    data.requestEdit({ kind: 'tasks', status: 'done' }, 't1', Date.UTC(2026, 10, 29));
    expect(data.get('tasks', 't1')?.facts).toEqual({ status: 'done', doneOn: '2026-11-29' });
    expect(data.pending('tasks', 't1')).toBe(true);
    const { edits } = data.takeEdits([], 2);
    expect(edits).toEqual([{ id: 'ed-1', kind: 'tasks', itemId: 't1', status: 'done', at: Date.UTC(2026, 10, 29) }]);
    // Taken again until the extension says it was applied (its reply may be lost)
    expect(data.takeEdits([], 3).edits).toHaveLength(1);
    expect(data.takeEdits([{ id: 'ed-1', applied: true }], 4).edits).toEqual([]);
    expect(data.pending('tasks', 't1')).toBe(false);
  });

  it('puts the extension’s copy back when it refuses an edit', () => {
    const { data } = setup();
    importAll(data, 'inbox', [item('i1', 'Hello', { status: 'unread', kind: 'message' })]);
    data.requestEdit({ kind: 'inbox', status: 'done' }, 'i1', 10);
    // A second edit replaces the first; the copy to go back to is still the extension's
    data.requestEdit({ kind: 'inbox', status: 'read' }, 'i1', 11);
    const { edits } = data.takeEdits([], 12);
    expect(edits.map(edit => edit.status)).toEqual(['read']);
    data.takeEdits([{ id: edits[0].id, applied: false }], 13);
    expect(data.get('inbox', 'i1')?.facts.status).toBe('unread');
  });

  it('keeps a waiting edit on top of an older copy the extension sends meanwhile', () => {
    const { data } = setup();
    importAll(data, 'tasks', [item('t1', 'Send the deck', { status: 'todo' })]);
    data.requestEdit({ kind: 'tasks', status: 'dropped' }, 't1', 2000);
    // A copy older than his edit, sent before the extension took it
    data.applyChanges(
      { kind: 'tasks', items: [item('t1', 'Send the deck v2', { status: 'todo' }, 1100)], keep: null },
      2001,
    );
    expect(data.get('tasks', 't1')).toMatchObject({
      title: 'Send the deck v2',
      facts: { status: 'done', dropped: 'yes' },
    });
    // Refused after all: the newer copy, not the first one, comes back
    const [edit] = data.takeEdits([], 12).edits;
    data.takeEdits([{ id: edit.id, applied: false }], 13);
    expect(data.get('tasks', 't1')?.facts).toEqual({ status: 'todo' });
  });

  it('lets a change made in the browser after his edit stand', () => {
    const { data } = setup();
    importAll(data, 'tasks', [item('t1', 'Send the deck', { status: 'todo' })]);
    data.requestEdit({ kind: 'tasks', status: 'done' }, 't1', 10);
    data.applyChanges({ kind: 'tasks', items: [item('t1', 'Send the deck', { status: 'todo' }, 20)], keep: null }, 21);
    expect(data.get('tasks', 't1')?.facts).toEqual({ status: 'todo' });
    expect(data.takeEdits([], 22).edits).toEqual([]);
  });

  it('forgets an edit whose item the extension removed, and changes Ava’s own tasks here', () => {
    const { data } = setup();
    importAll(data, 'tasks', [item('t1', 'Send the deck')]);
    data.requestEdit({ kind: 'tasks', status: 'done' }, 't1', 10);
    data.applyChanges({ kind: 'tasks', items: [], keep: [] }, 11);
    expect(data.takeEdits([], 12).edits).toEqual([]);
    const mine = data.addTask('Call the venue', '', null, 2);
    data.requestEdit({ kind: 'tasks', status: 'done' }, mine.id, 20);
    expect(data.get('tasks', mine.id)?.facts.status).toBe('done');
    expect(data.pending('tasks', mine.id)).toBe(false);
    expect(() => data.requestEdit({ kind: 'tasks', status: 'done' }, 'gone', 21)).toThrow('That task is gone.');
  });

  it('says nothing was imported before his first click', () => {
    const { data } = setup();
    expect(data.takeEdits([], 1).imported).toBe(false);
    expect(data.live(1)).toBe(false);
    importAll(data, 'tasks', []);
    data.takeEdits([], 1);
    expect(data.live(1)).toBe(true);
    expect(data.live(70_000)).toBe(false);
  });

  it('writes an edit in the import’s words', () => {
    expect(editedFacts('tasks', { status: 'done', dropped: 'yes', owner: 'Sam' }, 'open', 0)).toEqual({
      status: 'todo',
      owner: 'Sam',
    });
    expect(editedFacts('inbox', { status: 'unread', kind: 'approval' }, 'read', 0)).toEqual({
      status: 'read',
      kind: 'approval',
    });
  });
});

describe('the window’s Inbox, Tasks and People', () => {
  const call = async (routes: ReturnType<typeof workViewRoutes>, path: string, body: unknown = {}) => {
    const route = routes.find(entry => entry.path === path)!;
    expect(route.auth).toBe('desktop');
    const result = (await route.handler({ body } as RouteContext)) as { body: unknown };
    return result.body;
  };

  it('lists each kind in the shapes the window checks, and takes his edits', async () => {
    const { data } = setup();
    importAll(data, 'inbox', [
      item('i1', 'Approve the post', { kind: 'approval', status: 'unread' }),
      item('i2', 'Hello', { kind: 'message', status: 'read' }),
    ]);
    importAll(data, 'tasks', [item('t1', 'Send the deck', { status: 'done', dropped: 'yes' })]);
    importAll(data, 'people', [
      { ...item('p1', 'Sam Rivera'), text: 'Designer\nContacts: sam@example.com, +10000000000', aliases: ['Sammy'] },
    ]);
    const routes = workViewRoutes({ store: data, now: () => 5 });
    const inbox = desktopInboxViewReplySchema.parse(await call(routes, DESKTOP_WORK_ROUTES.inboxList));
    expect(inbox).toMatchObject({ unread: 1, approvals: 1, importedAt: 1, live: false });
    const tasks = desktopTasksReplySchema.parse(await call(routes, DESKTOP_WORK_ROUTES.tasksList));
    expect(tasks.tasks[0]).toMatchObject({ id: 't1', status: 'dropped', source: 'import', pending: false });
    const people = desktopPeopleReplySchema.parse(
      await call(routes, DESKTOP_WORK_ROUTES.peopleList, { query: 'sammy' }),
    );
    expect(people.people[0]).toMatchObject({
      name: 'Sam Rivera',
      about: 'Designer',
      contacts: ['sam@example.com', '+10000000000'],
    });
    await call(routes, DESKTOP_WORK_ROUTES.tasksSet, { id: 't1', status: 'open' });
    const after = desktopTasksReplySchema.parse(await call(routes, DESKTOP_WORK_ROUTES.tasksList));
    expect(after.tasks[0]).toMatchObject({ status: 'open', pending: true });
    await expect(call(routes, DESKTOP_WORK_ROUTES.inboxSet, { id: 'i1', status: 'snoozed' })).rejects.toThrow();
    await expect(call(routes, DESKTOP_WORK_ROUTES.inboxSet, { id: 'i1', status: 'done' })).rejects.toThrow(
      'Approve or Decline',
    );
    await call(routes, DESKTOP_WORK_ROUTES.inboxSet, { id: 'i1', status: 'read' });
    expect(data.takeEdits([], 6).edits).toHaveLength(2);
  });

  it('marks every unread item read in one click, each as his edit (#352)', async () => {
    const { data } = setup();
    importAll(data, 'inbox', [
      item('i1', 'Approve the post', { kind: 'approval', status: 'unread' }),
      item('i2', 'Hello', { kind: 'message', status: 'unread' }),
      item('i3', 'Old', { kind: 'message', status: 'read' }),
    ]);
    const routes = workViewRoutes({ store: data, now: () => 5 });
    expect(await call(routes, DESKTOP_WORK_ROUTES.inboxReadAll)).toEqual({ ok: true, marked: 2 });
    const inbox = desktopInboxViewReplySchema.parse(await call(routes, DESKTOP_WORK_ROUTES.inboxList));
    expect(inbox.unread).toBe(0);
    // An approval read is still waiting for his answer
    expect(inbox.approvals).toBe(1);
    expect(data.takeEdits([], 6).edits).toHaveLength(2);
    expect(await call(routes, DESKTOP_WORK_ROUTES.inboxReadAll)).toEqual({ ok: true, marked: 0 });
  });

  it('reads a task’s and a person’s facts as the import wrote them', () => {
    const task = {
      kind: 'tasks',
      source: 'ava',
      ...item('ava-1', 'Draft', { status: 'doing', due: '2026-12-01' }),
    } as const;
    expect(taskView(task, false)).toMatchObject({ status: 'open', doing: true, due: '2026-12-01' });
    expect(personView({ kind: 'people', source: 'import', ...item('p', 'Kim') })).toMatchObject({
      about: '',
      contacts: [],
    });
  });
});

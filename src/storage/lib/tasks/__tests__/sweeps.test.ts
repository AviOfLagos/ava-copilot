import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import { AviCopilotDb } from '../../threads/db';
import { EXPIRY_GRACE, createTaskStore, expiresAt } from '../store';
import type { TaskStore } from '../store';
import type { TaskCandidate } from '../types';

// #460: a sweep that reads a source again never brings back a task ticked off, and tasks past their time expire.
// Made-up records only: the repo is public

const DAY = 24 * 60 * 60 * 1000;
// Monday 7 December 2026, 10:00 local
const T0 = new Date(2026, 11, 7, 10).getTime();

let db: AviCopilotDb;
let clock: number;
let tasks: TaskStore;

// What the knowledge base's graph gives for an action in a chat (graphCandidate): `at` is when the chat last changed
const sweep = (fields: Partial<TaskCandidate> = {}): TaskCandidate => ({
  title: 'Send the contract to Ada',
  ownerName: 'Ada',
  workspaceId: 'ws-1',
  source: { kind: 'chat', id: 'thread-1' },
  at: T0,
  reread: true,
  ...fields,
});

beforeEach(() => {
  db = new AviCopilotDb(`tasks-sweeps-${crypto.randomUUID()}`);
  clock = T0;
  tasks = createTaskStore(db, { now: () => clock });
});

describe('a sweep reading a chat again', () => {
  it('keeps a task Avi ticked off closed when the chat got new messages after', async () => {
    const first = await tasks.record(sweep());
    clock = T0 + DAY;
    await tasks.setStatus(first!.task.id, 'done', 'avi');
    // The chat changed two days later: the sweep reads it again and finds the same action
    clock = T0 + 3 * DAY;
    const again = await tasks.record(sweep({ at: T0 + 3 * DAY }));
    expect(again).toMatchObject({ added: false, task: { id: first!.task.id, status: 'done' } });
    expect(await tasks.list()).toHaveLength(1);
  });

  it('still finds it weeks later, past the merge window', async () => {
    const first = await tasks.record(sweep());
    await tasks.setStatus(first!.task.id, 'dropped', 'avi');
    clock = T0 + 40 * DAY;
    const again = await tasks.record(sweep({ at: T0 + 40 * DAY }));
    expect(again?.added).toBe(false);
    expect((await tasks.list({ status: 'open' })).length).toBe(0);
  });

  it('does not make a second open task of one still open, past the merge window', async () => {
    const first = await tasks.record(sweep());
    clock = T0 + 30 * DAY;
    const again = await tasks.record(sweep({ at: T0 + 30 * DAY }));
    expect(again).toMatchObject({ added: false, task: { id: first!.task.id } });
  });

  it('does not keep an open task alive: a re-read leaves its last change as it was', async () => {
    const first = await tasks.record(sweep({ due: '2026-12-07' }));
    clock = T0 + 30 * DAY;
    const again = await tasks.record(sweep({ due: '2026-12-07', at: T0 + 30 * DAY }));
    expect(again?.task.updatedAt).toBe(first!.task.updatedAt);
    expect((await tasks.expireOverdue()).map(task => task.id)).toEqual([first!.task.id]);
  });

  it('finds a ticked-off task moved to another workspace', async () => {
    const first = await tasks.record(sweep());
    await tasks.move([first!.task.id], 'ws-2', 'avi');
    await tasks.setStatus(first!.task.id, 'done', 'avi');
    clock = T0 + 3 * DAY;
    const again = await tasks.record(sweep({ at: T0 + 3 * DAY }));
    expect(again).toMatchObject({ added: false, task: { id: first!.task.id, status: 'done', workspaceId: 'ws-2' } });
    expect(await tasks.list()).toHaveLength(1);
  });

  it('a new request for the same thing, from another source, is still a new task', async () => {
    const first = await tasks.record(sweep());
    await tasks.setStatus(first!.task.id, 'done', 'avi');
    clock = T0 + 3 * DAY;
    const fresh = await tasks.record(sweep({ source: { kind: 'chat', id: 'thread-2' }, at: T0 + 3 * DAY }));
    expect(fresh).toMatchObject({ added: true, task: { status: 'open' } });
  });

  it('an explicit request in the same chat (not a sweep) is still a new task', async () => {
    const first = await tasks.record(sweep());
    await tasks.setStatus(first!.task.id, 'done', 'avi');
    clock = T0 + 3 * DAY;
    const asked = await tasks.record(sweep({ reread: undefined, at: T0 + 3 * DAY }));
    expect(asked?.added).toBe(true);
  });
});

describe('task expiry', () => {
  it('a task expires a week after its due day and its last change; no due, no expiry', () => {
    expect(expiresAt({ updatedAt: T0 })).toBeNull();
    const dueEnd = new Date(2026, 11, 8).getTime();
    expect(expiresAt({ due: '2026-12-07', updatedAt: T0 })).toBe(dueEnd + EXPIRY_GRACE);
    expect(expiresAt({ due: '2026-12-01', updatedAt: T0 })).toBe(T0 + EXPIRY_GRACE);
  });

  it('drops overdue open tasks as expired, by Ava, and leaves the rest', async () => {
    const overdue = await tasks.add({ title: 'Book the room for the 7th', workspaceId: null, due: '2026-12-07' });
    const later = await tasks.add({ title: 'Send the January invoices', workspaceId: null, due: '2027-01-05' });
    const undated = await tasks.add({ title: 'Tidy the notes', workspaceId: null });
    const done = await tasks.add({ title: 'Already done', workspaceId: null, due: '2026-12-01' });
    await tasks.setStatus(done.id, 'done', 'avi');

    clock = T0 + 7 * DAY;
    expect(await tasks.expireOverdue()).toEqual([]);
    clock = T0 + 9 * DAY;
    const expired = await tasks.expireOverdue();
    expect(expired.map(task => task.id)).toEqual([overdue.id]);
    expect(await tasks.get(overdue.id)).toMatchObject({ status: 'dropped', doneBy: 'ava', expiredAt: clock });
    expect((await tasks.get(later.id))?.status).toBe('open');
    expect((await tasks.get(undated.id))?.status).toBe('open');
    expect((await tasks.get(done.id))?.status).toBe('done');
    // Running again changes nothing
    expect(await tasks.expireOverdue()).toEqual([]);
  });

  it('a touch after the due day keeps it alive; reopening clears the expiry', async () => {
    const task = await tasks.add({ title: 'Chase the printer', workspaceId: null, due: '2026-12-07' });
    clock = T0 + 5 * DAY;
    await tasks.update(task.id, { detail: 'Asked again' });
    clock = T0 + 9 * DAY;
    expect(await tasks.expireOverdue()).toEqual([]);
    clock = T0 + 13 * DAY;
    expect(await tasks.expireOverdue()).toHaveLength(1);

    const reopened = await tasks.setStatus(task.id, 'open', 'avi');
    expect(reopened?.expiredAt).toBeUndefined();
    expect(reopened?.doneBy).toBeUndefined();
    expect(await tasks.expireOverdue()).toEqual([]);
  });

  it('a task expired is never brought back by the sweep that read it', async () => {
    const first = await tasks.record(sweep({ due: '2026-12-07' }));
    clock = T0 + 9 * DAY;
    await tasks.expireOverdue();
    const again = await tasks.record(sweep({ due: '2026-12-07', at: T0 + 9 * DAY }));
    expect(again).toMatchObject({ added: false, task: { id: first!.task.id, status: 'dropped' } });
  });
});

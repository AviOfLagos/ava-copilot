import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { assistantTools } from '../assistant/tools';
import type { TurnState } from '../assistant/tools';
import { DataStore, TASK_EXPIRY_GRACE_MS, taskExpiresAt } from '../data/store';
import { taskView } from '../data/views';
import type { AvaStore } from '../assistant/store';

// #460: a recurring job's add_task does not bring back a task he ticked off, and Ava's own tasks expire.
// Made-up records only: the repo is public

const DAY = 24 * 60 * 60_000;
// Monday 7 December 2026, 10:00 local
const T0 = new Date(2026, 11, 7, 10).getTime();

function setup() {
  let ids = 0;
  let clock = T0;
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
    now: () => clock,
    timeZone: 'UTC',
    turn,
  });
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const call = (name: string, input: unknown) => (tools[name] as any).execute(input, { toolCallId: 't', messages: [] });
  return { data, call, advance: (ms: number) => (clock += ms), now: () => clock };
}

describe('add_task in a recurring sweep (#460)', () => {
  it('does not add the same open task twice', async () => {
    const { data, call } = setup();
    const first = await call('add_task', { title: 'Reply to the venue', notes: '' });
    const again = await call('add_task', { title: 'reply to the venue.', notes: '' });
    expect(again).toMatchObject({ added: false, id: first.id });
    expect(data.list('tasks')).toHaveLength(1);
  });

  it('keeps a task he marked done closed when the next sweep finds it again', async () => {
    const { data, call, advance } = setup();
    const first = await call('add_task', { title: 'Reply to the venue', notes: '' });
    await call('set_task_status', { id: first.id, status: 'done' });
    advance(DAY);
    const swept = await call('add_task', { title: 'Reply to the venue', notes: '' });
    expect(swept).toMatchObject({ added: false, id: first.id });
    expect(swept.note).toMatch(/stays so/);
    expect(data.list('tasks').map(item => item.facts.status)).toEqual(['done']);
  });

  it('adds it anew only when he asked for it to be done again', async () => {
    const { data, call } = setup();
    const first = await call('add_task', { title: 'Reply to the venue', notes: '' });
    await call('set_task_status', { id: first.id, status: 'done' });
    const again = await call('add_task', { title: 'Reply to the venue', notes: '', again: true });
    expect(again).toMatchObject({ added: true });
    expect(again.id).not.toBe(first.id);
    expect(data.list('tasks')).toHaveLength(2);
  });

  it('treats the same task with another due date as a new one (a weekly report)', async () => {
    const { data, call } = setup();
    const week1 = await call('add_task', { title: 'Send the weekly report', notes: '', due: '2026-12-14' });
    await call('set_task_status', { id: week1.id, status: 'done' });
    const week2 = await call('add_task', { title: 'Send the weekly report', notes: '', due: '2026-12-21' });
    expect(week2).toMatchObject({ added: true });
    expect(data.list('tasks')).toHaveLength(2);
  });

  it('treats a task in another workspace as a different one', async () => {
    const { data } = setup();
    data.addTask('Reply to the venue', '', null, T0, { workspaceId: 'ws-a' });
    expect(data.findOwnTask('Reply to the venue', 'ws-a')).not.toBeNull();
    expect(data.findOwnTask('Reply to the venue', null)).toBeNull();
  });
});

describe('Ava’s own tasks expire (#460)', () => {
  it('expires a week after the due day and the last change, never without an ISO due', () => {
    expect(taskExpiresAt({ facts: {}, updatedAt: T0 })).toBeNull();
    expect(taskExpiresAt({ facts: { due: 'Friday' }, updatedAt: T0 })).toBeNull();
    const dueEnd = new Date(2026, 11, 8).getTime();
    expect(taskExpiresAt({ facts: { due: '2026-12-07' }, updatedAt: T0 })).toBe(dueEnd + TASK_EXPIRY_GRACE_MS);
    // Touched after its due day: a week from that touch
    expect(taskExpiresAt({ facts: { due: '2026-12-07' }, updatedAt: T0 + 3 * DAY })).toBe(
      T0 + 3 * DAY + TASK_EXPIRY_GRACE_MS,
    );
  });

  it('drops an overdue task as expired, leaves the rest, and reopening clears it', () => {
    const { data, now, advance } = setup();
    const overdue = data.addTask('Book the room for the 7th', '', '2026-12-07', T0);
    const later = data.addTask('Send the January invoices', '', '2027-01-05', T0);
    const undated = data.addTask('Tidy the notes', '', null, T0);
    const done = data.addTask('Already done', '', '2026-12-07', T0);
    data.setTaskStatus(done.id, 'done', T0);

    advance(7 * DAY);
    expect(data.expireTasks(now())).toBe(0); // the due day ended less than a week ago
    advance(2 * DAY);
    expect(data.expireTasks(now())).toBe(1);

    const expired = data.get('tasks', overdue.id)!;
    expect(expired.facts).toMatchObject({ status: 'done', dropped: 'yes', expired: 'yes' });
    expect(taskView(expired, false)).toMatchObject({ status: 'dropped', expired: true });
    for (const id of [later.id, undated.id]) expect(data.get('tasks', id)!.facts.status).toBe('todo');
    expect(taskView(data.get('tasks', done.id)!, false).expired).toBeUndefined();

    const reopened = data.setTaskStatus(overdue.id, 'todo', now());
    expect(reopened.facts.expired).toBeUndefined();
    expect(reopened.facts.dropped).toBeUndefined();
    // Reopened today: alive for another week
    expect(data.expireTasks(now() + DAY)).toBe(0);
  });

  it('never expires a task from his board in the browser: it expires there', () => {
    const { data } = setup();
    data.importPart(
      {
        kind: 'tasks',
        importId: 'i1',
        first: true,
        last: true,
        items: [
          {
            id: 't1',
            title: 'Board task',
            text: '',
            facts: { status: 'todo', due: '2026-01-01' },
            aliases: [],
            updatedAt: 1,
          },
        ],
      },
      T0,
    );
    expect(data.expireTasks(T0 + 365 * DAY)).toBe(0);
  });
});

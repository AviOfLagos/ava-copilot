import type { DesktopInboxItem, DesktopTask, DesktopTodayReply } from '@protocol';
import { describe, expect, it } from 'vitest';
import {
  busyTasks,
  dayBounds,
  eventTime,
  todayRows,
  waitingItems,
  waitingLine,
  waitingRows,
} from '../views/home/home-text';

const item = (id: string, over: Partial<DesktopInboxItem> = {}): DesktopInboxItem => ({
  id,
  title: `Item ${id}`,
  body: '',
  kind: 'approval',
  from: 'ava',
  status: 'unread',
  priority: 'normal',
  date: null,
  updatedAt: 0,
  pending: false,
  ...over,
});
const task = (id: string, over: Partial<DesktopTask> = {}): DesktopTask => ({
  id,
  title: `Task ${id}`,
  notes: '',
  status: 'open',
  doing: true,
  due: null,
  owner: null,
  doneOn: null,
  from: null,
  source: 'ava',
  updatedAt: 0,
  pending: false,
  ...over,
});

describe('Home', () => {
  it('says how many things wait, in words', () => {
    expect(waitingLine(0)).toBe('Nothing waits for you.');
    expect(waitingLine(1)).toBe('One thing waits for you.');
    expect(waitingLine(2)).toBe('Two things wait for you.');
    expect(waitingLine(12)).toBe('12 things wait for you.');
  });

  it('shows only approvals still waiting, newest first', () => {
    const items = [
      item('old', { updatedAt: 1 }),
      item('new', { updatedAt: 3 }),
      item('done', { updatedAt: 4, status: 'done' }),
      item('note', { updatedAt: 5, kind: 'brief' }),
    ];
    const { shown, total } = waitingItems(items, 1);
    expect(total).toBe(2);
    expect(shown.map(entry => entry.id)).toEqual(['new']);
  });

  it('lists what Ava is working on now', () => {
    const tasks = [task('a', { updatedAt: 1 }), task('b', { doing: false }), task('c', { updatedAt: 2 })];
    expect(busyTasks(tasks).map(entry => entry.id)).toEqual(['c', 'a']);
  });

  it('leaves out what did not happen today', () => {
    const today = {
      asks: { app: 2, whatsapp: 1 },
      answers: 0,
      runs: { done: 1, failed: 0, other: 0 },
      calls: 0,
      callMinutes: 0,
    } as unknown as DesktopTodayReply;
    expect(todayRows(today)).toEqual([
      { label: 'You asked', value: '3 (1 on WhatsApp)' },
      { label: 'Tasks run', value: '1 done' },
    ]);
  });

  it('lists the requests waiting in chats, newest first, each opening its chat; the Inbox only named (#418)', () => {
    const record = (id: string, at: number, fields: Record<string, unknown> = {}) => ({
      id,
      chatId: `dc_${id}aaaaaaaa`,
      chatTitle: 'Launch plan',
      kind: 'approval' as const,
      title: `Ask ${id}`,
      createdAt: at,
      expiresAt: at + 60_000,
      ...fields,
    });
    const inbox = [item('i1', { updatedAt: 20 }), item('i2', { kind: 'note', updatedAt: 40 })];
    const { shown, total, inboxOnly } = waitingRows(
      [record('r1', 30), record('r2', 10, { kind: 'question', chatTitle: null })],
      5,
      inbox,
      3,
    );
    expect(shown.map(row => [row.key, row.where])).toEqual([
      ['r1', 'In “Launch plan”'],
      ['r2', 'Question · a chat'],
    ]);
    expect(shown[0]?.opens).toEqual({ chatId: 'dc_r1aaaaaaaa' });
    // Every kept request counts, even past the twenty sent; the Inbox's approvals are not counted twice
    expect([total, inboxOnly]).toEqual([5, 1]);
    // An older Ava Brain keeps no records: the Inbox's approvals are the list
    const older = waitingRows(null, 0, inbox);
    expect([older.shown.map(row => row.key), older.total, older.inboxOnly]).toEqual([['i1'], 1, 0]);
  });

  it('says when an event is, in his clock (#418)', () => {
    const at = (hour: number, minute = 0) => new Date(2026, 11, 15, hour, minute).getTime();
    expect(eventTime({ start: at(0), end: at(24), allDay: true }, at(10))).toBe('All day');
    expect(eventTime({ start: at(14), end: at(15), allDay: false }, at(10))).toBe('2:00 PM – 3:00 PM');
    expect(eventTime({ start: at(9, 30), end: at(10, 30), allDay: false }, at(10))).toBe('Now, until 10:30 AM');
    const { from, to } = dayBounds(at(10, 5));
    expect([from, to]).toEqual([at(0), at(24)]);
  });
});

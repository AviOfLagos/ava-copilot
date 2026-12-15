import type { DesktopInboxItem, DesktopTask, DesktopTodayReply } from '@protocol';
import { describe, expect, it } from 'vitest';
import { busyTasks, todayRows, waitingItems, waitingLine } from '../views/home/home-text';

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
});

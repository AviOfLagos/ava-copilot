import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { DesktopInboxItem, DesktopTask } from '@protocol';
import { railItems } from '../rail';
import { clearRegistry, listViews } from '../views/registry';
import {
  filterInbox,
  freshness,
  inboxWaiting,
  localDay,
  sourceLabel,
  taskFrom,
  tasksDue,
  tasksIn,
} from '../views/inbox/work-text';

// Made-up records only: the repo is public
const inbox = (id: string, extra: Partial<DesktopInboxItem> = {}): DesktopInboxItem => ({
  id,
  title: id,
  body: '',
  kind: 'message',
  from: 'system',
  status: 'read',
  priority: 'normal',
  date: null,
  updatedAt: 1,
  pending: false,
  ...extra,
});
const task = (id: string, extra: Partial<DesktopTask> = {}): DesktopTask => ({
  id,
  title: id,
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
  ...extra,
});

describe('Inbox, Tasks and People in the window', () => {
  beforeAll(() => {
    vi.useFakeTimers();
    vi.stubGlobal('window', { ava: { view: vi.fn(async () => ({ ok: false, message: 'Ava Brain is closed.' })) } });
  });
  afterAll(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    clearRegistry();
  });

  it('registers the work and knowledge views in the extension’s order, before Keys and Agents', async () => {
    await import('../views/register');
    // Other stages register their own views too: only the work and knowledge views and the built-ins are counted here
    const ours = (id: string) =>
      ['chat', 'inbox', 'tasks', 'people', 'knowledge', 'keys', 'agents', 'settings'].includes(id);
    expect(
      listViews()
        .map(view => view.id)
        .filter(ours),
    ).toEqual(['inbox', 'tasks', 'people', 'knowledge']);
    expect(
      railItems()
        .map(item => item.id)
        .filter(ours),
      // People is a tab of Knowledge, and Keys and Agents are in Settings (shell/places.ts)
    ).toEqual(['chat', 'inbox', 'tasks', 'knowledge', 'settings']);
    // No reading yet: no badge
    expect(
      listViews()
        .find(view => view.id === 'inbox')
        ?.count?.(),
    ).toBeNull();
  });

  it('filters the Inbox as the extension does, and counts what waits for him', () => {
    const items = [
      inbox('old', { updatedAt: 1, status: 'unread' }),
      inbox('approval', { updatedAt: 3, kind: 'approval', status: 'read' }),
      inbox('done', { updatedAt: 2, status: 'done' }),
    ];
    expect(filterInbox(items, 'all').map(item => item.id)).toEqual(['approval', 'done', 'old']);
    expect(filterInbox(items, 'unread').map(item => item.id)).toEqual(['old']);
    expect(filterInbox(items, 'approvals').map(item => item.id)).toEqual(['approval']);
    expect(inboxWaiting(items)).toBe(2);
    expect(sourceLabel('whatsapp-web')).toBe('WhatsApp');
    expect(sourceLabel('agent:a1')).toBe('Agent');
    // Hand QA 2026-12-08: no raw ids such as "followups" in the Inbox
    expect(sourceLabel('followups')).toBe('Follow-ups');
    expect(sourceLabel('mail-round')).toBe('Mail round');
    expect(sourceLabel('')).toBe('Ava');
  });

  it('sorts open tasks by due date, and counts the ones due', () => {
    const tasks = [
      task('none', { updatedAt: 9 }),
      task('later', { due: '2026-12-10' }),
      task('soon', { due: '2026-11-30' }),
      task('done', { status: 'done' }),
    ];
    expect(tasksIn(tasks, 'open').map(item => item.id)).toEqual(['soon', 'later', 'none']);
    expect(tasksIn(tasks, 'done').map(item => item.id)).toEqual(['done']);
    expect(tasksDue(tasks, '2026-11-30')).toBe(1);
    expect(localDay(new Date(2026, 0, 5))).toBe('2026-01-05');
    expect(taskFrom('meeting')).toBe('From a meeting');
    expect(taskFrom(null)).toBeNull();
  });

  it('says when the copy is not from the browser yet, or not current', () => {
    expect(freshness({ importedAt: null, live: false })).toContain('Import into Ava Brain');
    expect(freshness({ importedAt: 1, live: false })).toContain('The browser is closed');
    expect(freshness({ importedAt: 1, live: true })).toBeNull();
    expect(freshness({ importedAt: 1, live: false }, false)).not.toContain('change here');
  });
});

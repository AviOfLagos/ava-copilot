import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DesktopInboxItem } from '@protocol';
import { isTarget, parseTarget, targetUrl } from '../../shared/targets';
import { inboxNotice } from '../views/inbox/notices';
import { focusOutcome } from '../views/inbox/work-text';
import { jobTarget } from '../views/tasks/jobs-text';

// Made-up records only: the repo is public
const inbox = (id: string, extra: Partial<DesktopInboxItem> = {}): DesktopInboxItem => ({
  id,
  title: id,
  body: '',
  kind: 'message',
  from: 'system',
  status: 'unread',
  priority: 'high',
  date: null,
  updatedAt: 1,
  pending: false,
  ...extra,
});

describe('ava:// links name the item that needs him', () => {
  it('reads an Inbox item, a task, and a page alone', () => {
    expect(parseTarget('ava://inbox/system%7Cneeds%3Arun-1%3Alogin')).toEqual({
      view: 'inbox',
      id: 'system|needs:run-1:login',
    });
    expect(parseTarget('ava://tasks/job_1')).toEqual({ view: 'tasks', id: 'job_1' });
    expect(parseTarget('ava://inbox')).toEqual({ view: 'inbox', id: null });
    expect(parseTarget('ava://chat/anything')).toEqual({ view: 'chat', id: null });
  });

  it('turns back into the same link', () => {
    const target = { view: 'inbox', id: 'system|needs:run-1:login' } as const;
    expect(parseTarget(targetUrl(target))).toEqual(target);
    expect(targetUrl({ view: 'tasks', id: null })).toBe('ava://tasks');
  });

  it('acts on nothing else', () => {
    for (const url of [
      'https://example.com/inbox/1',
      'ava://settings/keys',
      'ava://',
      'javascript:alert(1)',
      'ava://inbox/%E0%A4%A',
    ])
      expect(parseTarget(url)?.id ?? null).toBeNull();
    expect(parseTarget('ava://settings/keys')).toBeNull();
    expect(parseTarget(`ava://inbox/${'x'.repeat(400)}`)).toEqual({ view: 'inbox', id: null });
    expect(isTarget({ view: 'inbox', id: 'a' })).toBe(true);
    expect(parseTarget('ava://keys')).toBeNull();
    expect(isTarget({ view: 'settings', id: null })).toBe(false);
    expect(isTarget('inbox')).toBe(false);
  });
});

describe('every Mac notification carries its item', () => {
  it('an Inbox notice opens the one item, several open the unread ones', () => {
    const seen = { seen: new Set<string>(), lastAt: 0 };
    const one = inboxNotice(seen, [inbox('a', { kind: 'approval' })], true, 10 * 60_000);
    expect(one.notice?.target).toEqual({ view: 'inbox', id: 'a' });
    const many = inboxNotice(
      seen,
      [inbox('a', { kind: 'approval' }), inbox('b', { kind: 'approval' })],
      true,
      10 * 60_000,
    );
    expect(many.notice?.target).toEqual({ view: 'inbox', id: null });
  });

  it('a task notice names its task', () => {
    expect(jobTarget({ id: 'job_1' })).toEqual({ view: 'tasks', id: 'job_1' });
    expect(isTarget(jobTarget({ id: 'job_1' }))).toBe(true);
  });
});

describe('the click lands on the item, or says it is gone', () => {
  it('finds the item, says when it is gone, opens the list for several', () => {
    const items = [inbox('a'), inbox('b')];
    expect(focusOutcome(items, 'b')).toEqual({ kind: 'item', item: items[1] });
    expect(focusOutcome(items, 'gone')).toEqual({ kind: 'gone' });
    expect(focusOutcome(items, null)).toEqual({ kind: 'list' });
  });
});

describe('a click opens the view and leaves the item for it', () => {
  const events: unknown[] = [];
  beforeEach(() => {
    vi.resetModules();
    events.length = 0;
    vi.stubGlobal('window', {
      dispatchEvent: (event: CustomEvent) => events.push(event.detail),
      focus: vi.fn(),
      ava: { focusWindow: vi.fn(async () => undefined) },
    });
    vi.stubGlobal(
      'CustomEvent',
      class {
        constructor(
          public type: string,
          public init: { detail: unknown },
        ) {}
        get detail() {
          return this.init.detail;
        }
      },
    );
  });
  afterEach(() => vi.unstubAllGlobals());

  it('opens the view, brings the window forward and keeps the item for the view', async () => {
    const { clickNotice } = await import('../views/notify');
    const { pendingFocus } = await import('../views/focus');
    clickNotice({ view: 'inbox', id: 'a' });
    expect(events).toEqual(['inbox']);
    expect((window as unknown as { ava: { focusWindow: () => void } }).ava.focusWindow).toHaveBeenCalled();
    expect(pendingFocus()).toMatchObject({ view: 'inbox', id: 'a' });
  });

  it('a test run raises no Mac notification', async () => {
    const shown = vi.fn();
    vi.stubGlobal('Notification', shown);
    const { notificationsHeld, showMacNotice } = await import('../views/notify');
    expect(notificationsHeld()).toBe(true);
    showMacNotice({ title: 'Sign in needed', body: '', tag: 'inbox:a', target: { view: 'inbox', id: 'a' } });
    expect(shown).not.toHaveBeenCalled();
  });
});

// The guard: a notification made anywhere else would skip the test hold and the item it is about
describe('the window raises notifications in one place', () => {
  it('has no other `new Notification`', async () => {
    const { readdirSync, readFileSync, statSync } = await import('node:fs');
    const { join, relative } = await import('node:path');
    const root = join(__dirname, '..', '..');
    const files = (dir: string): string[] =>
      readdirSync(dir).flatMap(name => {
        const path = join(dir, name);
        if (statSync(path).isDirectory()) return name === '__tests__' ? [] : files(path);
        return /\.(ts|tsx)$/.test(name) ? [path] : [];
      });
    const callers = files(root)
      .filter(path => /new Notification\s*\(/.test(readFileSync(path, 'utf8')))
      .map(path => relative(root, path));
    // main.ts: "A new Ava is installed", whose click restarts Ava
    expect(callers.sort()).toEqual([join('main', 'main.ts'), join('renderer', 'views', 'notify.ts')]);
  });
});

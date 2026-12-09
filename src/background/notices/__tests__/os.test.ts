import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { HELD_NOTIFICATIONS_KEY, OS_NOTIFICATIONS_HELD_KEY, showNotification, targetOf } from '../os';

const options = { type: 'basic', iconUrl: 'icon.png', title: 'Sign in needed', message: 'A scripted test' } as const;

describe('showNotification', () => {
  let local: Record<string, unknown>;
  let session: Record<string, unknown>;
  const create = vi.fn(async (id: string) => id);

  beforeEach(() => {
    local = {};
    session = {};
    create.mockClear();
    vi.stubGlobal('chrome', {
      notifications: { create },
      storage: {
        local: { get: vi.fn(async (key: string) => (key in local ? { [key]: local[key] } : {})) },
        session: {
          get: vi.fn(async (key: string) => (key in session ? { [key]: session[key] } : {})),
          set: vi.fn(async (values: Record<string, unknown>) => Object.assign(session, values)),
        },
      },
    });
  });

  it('raises the notification in an ordinary browser', async () => {
    await showNotification('inbox:1', options);
    expect(create).toHaveBeenCalledWith('inbox:1', options);
  });

  it('only records it in a test browser, so a test never reaches the Mac’s Notification Center', async () => {
    local[OS_NOTIFICATIONS_HELD_KEY] = true;
    await Promise.all([showNotification('inbox:1', options), showNotification('inbox:2', options)]);
    expect(create).not.toHaveBeenCalled();
    expect((session[HELD_NOTIFICATIONS_KEY] as { id: string }[]).map(entry => entry.id)).toEqual([
      'inbox:1',
      'inbox:2',
    ]);
  });
});

// The guard: a new notification anywhere else would skip the test hold, and a test run would reach the real Mac again
describe('every OS notification goes through showNotification', () => {
  const root = join(__dirname, '..', '..', '..');
  const files = (dir: string): string[] =>
    readdirSync(dir).flatMap(name => {
      const path = join(dir, name);
      if (statSync(path).isDirectory()) return name === '__tests__' || name === 'node_modules' ? [] : files(path);
      return /\.(ts|tsx)$/.test(name) ? [path] : [];
    });

  it('has no other caller of chrome.notifications.create', () => {
    const callers = files(root)
      .filter(path => /chrome\.notifications\s*\??\.\s*create\s*\(/.test(readFileSync(path, 'utf8')))
      .map(path => relative(root, path));
    expect(callers).toEqual([join('background', 'notices', 'os.ts')]);
  });
});

describe('a notification keeps its target for the click', () => {
  it('stores the target by notification id, and records it in a test browser too', async () => {
    const local: Record<string, unknown> = { [OS_NOTIFICATIONS_HELD_KEY]: true };
    const session: Record<string, unknown> = {};
    vi.stubGlobal('chrome', {
      notifications: { create: vi.fn() },
      storage: {
        local: { get: vi.fn(async (key: string) => ({ [key]: local[key] })) },
        session: {
          get: vi.fn(async (key: string) => (key in session ? { [key]: session[key] } : {})),
          set: vi.fn(async (values: Record<string, unknown>) => Object.assign(session, values)),
        },
      },
    });
    await showNotification('inbox:1', options, { kind: 'inbox', itemId: '1' });
    expect(await targetOf('inbox:1')).toEqual({ kind: 'inbox', itemId: '1' });
    expect(await targetOf('brief')).toBeNull();
    expect((session[HELD_NOTIFICATIONS_KEY] as { target: unknown }[])[0].target).toEqual({
      kind: 'inbox',
      itemId: '1',
    });
  });
});

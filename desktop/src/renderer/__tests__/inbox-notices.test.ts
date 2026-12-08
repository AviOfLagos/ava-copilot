import { describe, expect, it } from 'vitest';
import type { DesktopInboxItem } from '@protocol';
import { NOTICE_GAP_MS, inboxNotice } from '../views/inbox/notices';
import type { NoticeState } from '../views/inbox/notices';

const item = (id: string, changes: Partial<DesktopInboxItem> = {}): DesktopInboxItem => ({
  id,
  title: `Item ${id}`,
  body: 'From outside: never shown in a notification',
  kind: 'message',
  from: 'agent:x',
  status: 'unread',
  priority: 'normal',
  date: null,
  updatedAt: 1,
  pending: false,
  ...changes,
});

const T = 10_000_000;

describe('Inbox notifications', () => {
  it('the first read only learns what is there', () => {
    const first = inboxNotice({ seen: null, lastAt: 0 }, [item('a', { kind: 'approval' })], false, T);
    expect(first.notice).toBeNull();
    expect([...first.state.seen!]).toEqual(['a']);
  });

  it('an empty first answer learns nothing, and an item that leaves the list and comes back is not new', () => {
    const empty = inboxNotice({ seen: null, lastAt: 0 }, [], false, T);
    expect(empty.state.seen).toBeNull();
    const learned = inboxNotice(empty.state, [item('a', { kind: 'approval' })], false, T);
    expect(learned.notice).toBeNull();
    const gone = inboxNotice(learned.state, [item('b')], false, T);
    expect(inboxNotice(gone.state, [item('a', { kind: 'approval' })], false, T + NOTICE_GAP_MS).notice).toBeNull();
  });

  it('a new approval is shown, with its title and never its body', () => {
    const state: NoticeState = { seen: new Set(['a']), lastAt: 0 };
    const next = inboxNotice(state, [item('a'), item('b', { kind: 'approval', title: 'Send the invoice?' })], true, T);
    expect(next.notice).toEqual({
      title: 'Ava needs your OK',
      body: 'Send the invoice?',
      tag: 'inbox:b',
      target: { view: 'inbox', id: 'b' },
    });
    expect(next.notice!.body).not.toContain('outside');
    expect(next.state.lastAt).toBe(T);
  });

  it('a high-priority item only while the browser is closed (the extension shows it otherwise); a normal one never', () => {
    const state: NoticeState = { seen: new Set(), lastAt: 0 };
    const high = [item('h', { priority: 'high' })];
    expect(inboxNotice(state, high, true, T).notice).toBeNull();
    expect(inboxNotice(state, high, false, T).notice?.tag).toBe('inbox:h');
    expect(inboxNotice(state, [item('n')], false, T).notice).toBeNull();
    expect(inboxNotice(state, [item('r', { kind: 'approval', status: 'read' })], false, T).notice).toBeNull();
  });

  it('one notification for a burst, and none again inside two minutes', () => {
    const state: NoticeState = { seen: new Set(), lastAt: 0 };
    const burst = inboxNotice(state, [item('a', { kind: 'approval' }), item('b', { priority: 'high' })], false, T);
    expect(burst.notice).toEqual({
      title: 'Ava needs your OK',
      body: '2 things wait in the Inbox, 1 for your OK.',
      tag: 'inbox:many',
      target: { view: 'inbox', id: null },
    });
    const soon = inboxNotice(burst.state, [item('a'), item('b'), item('c', { kind: 'approval' })], false, T + 1000);
    expect(soon.notice).toBeNull();
    // Seen now, so not raised later either
    const later = inboxNotice(soon.state, [item('c', { kind: 'approval' })], false, T + NOTICE_GAP_MS + 1);
    expect(later.notice).toBeNull();
  });
});

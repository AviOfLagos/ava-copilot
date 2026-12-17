import { describe, expect, it } from 'vitest';
import { DESKTOP_CHATS_ROUTES } from '@protocol';
import { AvaStore } from '../assistant/store';
import type { Assistant } from '../assistant/loop';
import { chatsRoutes } from '../chats/routes';
import { ChatsStore } from '../chats/store';
import { DesktopChannel } from '../desktop/channel';

const A = 'dc_workspacechat01';
const B = 'dc_workspacechat02';

function setup() {
  const store = new AvaStore(':memory:');
  const chats = new ChatsStore(store.database);
  const channel = new DesktopChannel(() => 5000);
  // No model of her own: a message goes to the browser and is kept in the list
  const assistant = { ready: () => false, approve: () => null, busyWith: () => false } as unknown as Assistant;
  const routes = chatsRoutes({ chats, assistant, channel, store, now: () => 1000 });
  const call = async (path: string, body: unknown) => {
    const reply = await routes.find(route => route.path === path)!.handler({ body } as never);
    return (reply as { body: Record<string, unknown> }).body;
  };
  return { store, chats, call };
}

describe('Chats in workspaces (#418)', () => {
  it('opens an older database with every chat in General', () => {
    const store = new AvaStore(':memory:');
    // Ava Brain before workspaces: the chats table without the column, and one chat in it
    store.database.exec(`CREATE TABLE IF NOT EXISTS chats (id TEXT PRIMARY KEY, title TEXT, pinned INTEGER NOT NULL
      DEFAULT 0, model TEXT, summary TEXT, summary_upto INTEGER, summary_tainted INTEGER NOT NULL DEFAULT 0,
      summary_at INTEGER, auto INTEGER NOT NULL DEFAULT 0)`);
    store.database.exec(`INSERT INTO chats (id, title) VALUES ('${A}', 'Old one')`);
    store.add(A, { role: 'user', text: 'From before', at: 1, tainted: false });
    const chats = new ChatsStore(store.database);
    expect(chats.list('').map(item => [item.id, item.workspaceId])).toEqual([[A, null]]);
    expect(chats.list('', true, null).map(item => item.id)).toEqual([A]);
    expect(chats.list('', true, 'ws_one')).toEqual([]);
    expect(chats.meta(A)).toMatchObject({ title: 'Old one', workspaceId: null });
  });

  it('files a new chat where he started it, and lists by workspace', async () => {
    const { chats, call } = setup();
    await call(DESKTOP_CHATS_ROUTES.send, {
      requestId: 'req-ws-0001',
      chatId: A,
      text: 'Plan it',
      workspaceId: 'ws_one',
    });
    await call(DESKTOP_CHATS_ROUTES.send, { requestId: 'req-ws-0002', chatId: B, text: 'Other', workspaceId: null });
    expect(chats.list('', true, 'ws_one').map(item => item.id)).toEqual([A]);
    expect(chats.list('', true, null).map(item => item.id)).toEqual([B]);
    expect(
      chats
        .list('')
        .map(item => item.id)
        .sort(),
    ).toEqual([A, B]);
    const listed = await call(DESKTOP_CHATS_ROUTES.list, { workspace: 'ws_one' });
    expect((listed.chats as { id: string; workspaceId: string }[]).map(item => [item.id, item.workspaceId])).toEqual([
      [A, 'ws_one'],
    ]);
    const got = await call(DESKTOP_CHATS_ROUTES.get, { chatId: A });
    expect((got.chat as { workspaceId: string }).workspaceId).toBe('ws_one');
  });

  it('never moves a chat with messages because a later send came from elsewhere', async () => {
    const { chats, call } = setup();
    await call(DESKTOP_CHATS_ROUTES.send, {
      requestId: 'req-ws-0003',
      chatId: A,
      text: 'First',
      workspaceId: 'ws_one',
    });
    await call(DESKTOP_CHATS_ROUTES.send, { requestId: 'req-ws-0004', chatId: A, text: 'Then', workspaceId: 'ws_two' });
    expect(chats.meta(A).workspaceId).toBe('ws_one');
  });

  it('keeps a chat where it is when its first message is edited and sent again', async () => {
    const { chats, call } = setup();
    await call(DESKTOP_CHATS_ROUTES.send, {
      requestId: 'req-ws-0007',
      chatId: A,
      text: 'First',
      workspaceId: 'ws_one',
    });
    chats.rewind(A, chats.messages(A)[0].id);
    await call(DESKTOP_CHATS_ROUTES.send, {
      requestId: 'req-ws-0008',
      chatId: A,
      text: 'Edited',
      workspaceId: 'ws_two',
    });
    expect(chats.meta(A).workspaceId).toBe('ws_one');
  });

  it('moves a chat on his click, back to General too, and a branch keeps its workspace', async () => {
    const { chats, call, store } = setup();
    store.add(A, { role: 'user', text: 'Hello', at: 1, tainted: false });
    await call(DESKTOP_CHATS_ROUTES.workspace, { requestId: 'req-ws-0005', chatId: A, workspaceId: 'ws_two' });
    expect(chats.meta(A).workspaceId).toBe('ws_two');
    const first = chats.messages(A)[0];
    chats.branch(A, first.id, B);
    expect(chats.meta(B).workspaceId).toBe('ws_two');
    await call(DESKTOP_CHATS_ROUTES.workspace, { requestId: 'req-ws-0006', chatId: A, workspaceId: null });
    expect(chats.meta(A).workspaceId).toBeNull();
  });
});

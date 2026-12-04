import { describe, expect, it } from 'vitest';
import { DESKTOP_CHATS_ROUTES } from '@protocol';
import { AvaStore } from '../assistant/store';
import type { Assistant } from '../assistant/loop';
import { chatsRoutes } from '../chats/routes';
import { ChatsStore } from '../chats/store';
import { DesktopChannel } from '../desktop/channel';

const CHAT = 'dc_browserchat01';

describe('A chat the browser answers', () => {
  it('is kept in the list with its answer, marked as outside content', async () => {
    const store = new AvaStore(':memory:');
    const chats = new ChatsStore(store.database);
    const channel = new DesktopChannel(() => 5000);
    // No model of her own: the message goes to the browser
    const assistant = { ready: () => false, approve: () => null } as unknown as Assistant;
    const routes = chatsRoutes({ chats, assistant, channel, store, now: () => 1000 });
    const send = routes.find(route => route.path === DESKTOP_CHATS_ROUTES.send)!;
    await send.handler({ body: { requestId: 'req-browser1', chatId: CHAT, text: 'What is on the news?' } } as never);
    expect(channel.pending().map(message => message.text)).toEqual(['What is on the news?']);
    expect(chats.list('').map(item => item.id)).toContain(CHAT);
    channel.reply(CHAT, 'working', '');
    channel.reply(CHAT, 'answer', 'Three stories today.');
    // Another chat's answer is not kept here
    channel.reply('dc_otherchat0001', 'answer', 'Not this one.');
    const kept = chats.messages(CHAT);
    expect(kept.map(message => [message.role, message.text])).toEqual([
      ['user', 'What is on the news?'],
      ['assistant', 'Three stories today.'],
    ]);
    expect(store.history(CHAT, 10).at(-1)?.tainted).toBe(true);
    // Only the answers asked for are kept
    channel.reply(CHAT, 'answer', 'A late extra.');
    expect(chats.messages(CHAT)).toHaveLength(2);
  });
});

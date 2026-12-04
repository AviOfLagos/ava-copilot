import { describe, expect, it } from 'vitest';
import { DESKTOP_CHATS_ROUTES } from '@protocol';
import { AvaStore } from '../assistant/store';
import type { Assistant } from '../assistant/loop';
import { chatsRoutes } from '../chats/routes';
import { ChatsStore } from '../chats/store';
import { DesktopChannel } from '../desktop/channel';
import { learnedKey } from '../memory/learn';

const CHAT = 'dc_branchsource01';

describe('Branching a chat', () => {
  it('makes a new chat with the messages up to the one he chose; the first stays as it was', async () => {
    const store = new AvaStore(':memory:');
    const chats = new ChatsStore(store.database);
    store.add(CHAT, { role: 'user', text: 'Plan my week', at: 1, tainted: false });
    store.add(CHAT, { role: 'assistant', text: 'Monday: gym', at: 2, tainted: true });
    store.add(CHAT, { role: 'user', text: 'Make it lighter', at: 3, tainted: false });
    store.add(CHAT, { role: 'assistant', text: 'Monday: walk', at: 4, tainted: false });
    chats.annotateLast(CHAT, 'assistant', {
      tools: [{ id: 't', name: 'recall', input: '{}', output: 'ok', ok: true }],
    });
    chats.setModel(CHAT, 'fake-large');
    const [first, answer] = chats.messages(CHAT);
    // Ava already learned from his first message
    store.setSetting(learnedKey(CHAT), String(first.id));
    const assistant = { busyWith: () => false } as unknown as Assistant;
    const routes = chatsRoutes({ chats, assistant, channel: new DesktopChannel() });
    const branch = routes.find(route => route.path === DESKTOP_CHATS_ROUTES.branch)!;
    const reply = (await branch.handler({
      body: { requestId: 'req-branch1', chatId: CHAT, messageId: answer.id },
    } as never)) as { body: { chatId: string; copied: number } };
    const copy = reply.body.chatId;
    expect(copy).toMatch(/^dc_[a-z0-9]{20}$/);
    expect(reply.body.copied).toBe(2);
    expect(chats.messages(copy).map(message => message.text)).toEqual(['Plan my week', 'Monday: gym']);
    // Taint comes along: what the branch reads follows the same rules
    expect(store.history(copy, 10).at(-1)?.tainted).toBe(true);
    expect(chats.meta(copy)).toMatchObject({ title: 'Plan my week (branch)', model: 'fake-large' });
    expect(chats.messages(CHAT)).toHaveLength(4);
    expect(store.setting(learnedKey(copy))).toBe(String(chats.messages(copy)[0].id));
    await expect(
      branch.handler({ body: { requestId: 'req-branch2', chatId: 'dc_nosuchchat0001', messageId: 1 } } as never),
    ).rejects.toThrow(/not in this chat/);
    const busy = chatsRoutes({
      chats,
      assistant: { busyWith: () => true } as unknown as Assistant,
      channel: new DesktopChannel(),
    }).find(route => route.path === DESKTOP_CHATS_ROUTES.branch)!;
    await expect(
      busy.handler({ body: { requestId: 'req-branch3', chatId: CHAT, messageId: answer.id } } as never),
    ).rejects.toThrow(/still answering/);
  });
});

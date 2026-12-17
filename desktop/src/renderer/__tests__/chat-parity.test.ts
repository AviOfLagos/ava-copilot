import { describe, expect, it } from 'vitest';
import { addSent, applyReplies, askedBefore, emptyChat, fromStored, lastEditable } from '../chat';
import type { ChatState } from '../chat';
import { parseBlocks, parseInline } from '../chat/markdown';

const view = (messages: { id: number; role: 'user' | 'assistant'; text: string; at: number }[], upTo?: number) => ({
  id: 'dc_abcdefgh12',
  title: 'T',
  pinned: false,
  model: null,
  auto: false,
  workspaceId: null,
  busy: false,
  summary: upTo ? { upTo, at: 5 } : null,
  messages: messages.map(message => ({ ...message, tools: [], attachments: [] })),
});

describe('Markdown in answers', () => {
  it('reads headings, lists, code, quotes and tables', () => {
    const blocks = parseBlocks(
      '# Plan\n\n- one\n- two\n\n```ts\nconst x = 1;\n```\n\n> quoted\n\n| A | B |\n|---|---|\n| 1 | 2 |',
    );
    expect(blocks.map(block => block.kind)).toEqual(['heading', 'list', 'code', 'quote', 'table']);
    expect(blocks[2]).toMatchObject({ lang: 'ts', text: 'const x = 1;' });
    expect(blocks[4]).toMatchObject({ head: ['A', 'B'], rows: [['1', '2']] });
  });

  it('links only to https and mailto', () => {
    expect(parseInline('[a](https://x.example)')[0]).toMatchObject({ kind: 'link', href: 'https://x.example' });
    expect(parseInline('[a](javascript:alert(1))').every(node => node.kind === 'text')).toBe(true);
    expect(parseInline('**bold** and `code`').map(node => node.kind)).toEqual(['strong', 'text', 'code']);
  });
});

describe('The chat as Ava Brain keeps it', () => {
  it('keeps the window’s notes in their place and drops words now kept', () => {
    const state: ChatState = {
      ...emptyChat('dc_abcdefgh12'),
      lines: [
        { id: 'm1', role: 'you', text: 'hi', at: 100 },
        { id: 'n1', role: 'note', tone: 'error', text: 'Model busy', at: 250 },
      ],
    };
    const next = fromStored(
      state,
      view([
        { id: 1, role: 'user', text: 'hi', at: 101 },
        { id: 2, role: 'assistant', text: 'hello', at: 200 },
      ]),
    );
    expect(next.lines.map(line => line.id)).toEqual(['s1', 's2', 'n1']);
    expect(lastEditable(next)).toMatchObject({ mid: 1 });
    expect(askedBefore(next, next.lines[1])).toMatchObject({ text: 'hi' });
  });

  it('marks where the summary ends', () => {
    const next = fromStored(
      emptyChat('dc_abcdefgh12'),
      view(
        [
          { id: 1, role: 'user', text: 'a', at: 1 },
          { id: 2, role: 'assistant', text: 'b', at: 2 },
          { id: 3, role: 'user', text: 'c', at: 3 },
        ],
        2,
      ),
    );
    expect(next.lines.map(line => line.id)).toEqual(['s1', 's2', 'summary', 's3']);
  });
});

describe('Working, as Ava Brain says', () => {
  const id = 'dc_abcdefgh12';
  it('ends when Ava Brain is no longer busy and he sent nothing (a compact)', () => {
    const busy = fromStored(emptyChat(id), { ...view([]), busy: true });
    expect(busy.working).toBe(true);
    expect(fromStored(busy, view([])).working).toBe(false);
  });
  it('stays on for his own send until its answer comes', () => {
    const sent = addSent(emptyChat(id), 'hi', 1000, 'm1');
    expect(fromStored(sent, view([])).working).toBe(true);
    const answered = applyReplies(sent, [{ seq: 1, chatId: id, kind: 'answer', text: 'hello', at: 2000 }]);
    expect(answered.working).toBe(false);
    expect(answered.sent).toBe(false);
  });
  it('shows a message with only attachments, and a long answer, once', () => {
    let state = addSent(emptyChat(id), '', 1000, 'm1', [{ name: 'a.txt', kind: 'text', mime: 'text/plain', size: 3 }]);
    const long = 'x'.repeat(25_000);
    state = applyReplies(state, [{ seq: 1, chatId: id, kind: 'answer', text: long.slice(0, 20_000), at: 2000 }]);
    const next = fromStored(
      state,
      view([
        { id: 1, role: 'user', text: 'Have a look at what I attached.', at: 1000 },
        { id: 2, role: 'assistant', text: long, at: 2000 },
      ]),
    );
    expect(next.lines.map(line => line.role)).toEqual(['you', 'ava']);
  });
});

describe('Auto mode (#211)', () => {
  it('reads an older Ava Brain without the switch as off', async () => {
    const { chatsGetReplySchema } = await import('@protocol');
    const reply = chatsGetReplySchema.parse({
      ok: true,
      chat: { id: 'dc_abcdefgh12', title: 'x', pinned: false, model: null, messages: [], summary: null, busy: false },
    });
    expect(reply.chat.auto).toBe(false);
  });

  it('says plainly what still asks', async () => {
    const { AUTO_STILL_ASKS, AUTO_TIP } = await import('../chat/ChatTop');
    expect(AUTO_STILL_ASKS).toMatch(/Sending to someone, your connected services/);
    expect(AUTO_TIP).toContain('without asking');
  });
});

describe('chats per window and site (#213)', () => {
  it('opens a window on its own chat, and keeps it apart from the main window', async () => {
    const { chatStorageKey, windowChatId } = await import('../chat');
    expect(windowChatId('?chat=dc_abcdefgh12')).toBe('dc_abcdefgh12');
    expect(windowChatId('')).toBeNull();
    expect(windowChatId('?chat=../../etc')).toBeNull();
    expect(chatStorageKey('ava-desktop-chat', null)).toBe('ava-desktop-chat');
    expect(chatStorageKey('ava-desktop-chat', 'dc_abcdefgh12')).toBe('ava-desktop-chat:dc_abcdefgh12');
  });

  it('keeps a chat window on its own chat, whatever was saved', async () => {
    const { startingChat } = await import('../chat');
    const other = { chatId: 'dc_otherchat01', lines: [{ id: 'a', role: 'user', text: 'hi' }] };
    expect(startingChat(other, 'dc_newchat0001', 'dc_ownchat0001').chatId).toBe('dc_ownchat0001');
    expect(startingChat(other, 'dc_newchat0001', 'dc_ownchat0001').lines).toEqual([]);
    expect(startingChat(other, 'dc_newchat0001', null).chatId).toBe('dc_otherchat01');
    const own = { chatId: 'dc_ownchat0001', lines: [{ id: 'a', role: 'user', text: 'hi' }] };
    expect(startingChat(own, 'dc_newchat0001', 'dc_ownchat0001').lines).toHaveLength(1);
  });

  it('says which sites a chat is about', async () => {
    const { sitesLabel } = await import('../chat/ChatList');
    expect(sitesLabel(['example.com', 'docs.example.org'])).toBe('on example.com, docs.example.org');
    expect(sitesLabel([])).toBe('');
  });

  it('reads an older Ava Brain without sites as none', async () => {
    const { chatListItemSchema } = await import('@protocol');
    const item = chatListItemSchema.parse({
      id: 'dc_abcdefgh12',
      title: 'x',
      pinned: false,
      updatedAt: 1,
      messages: 2,
      model: null,
    });
    expect(item.sites).toEqual([]);
  });
});

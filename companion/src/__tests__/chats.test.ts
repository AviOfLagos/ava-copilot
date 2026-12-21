import { MockLanguageModelV4 } from 'ai/test';
import { describe, expect, it } from 'vitest';
import { Capabilities } from '../assistant/capabilities/capability';
import { Assistant, STOPPED_NOTE, withFiles } from '../assistant/loop';
import { AvaStore } from '../assistant/store';
import { COMPACT_CHARS, needsCompact } from '../chats/compact';
import { ChatsStore, defaultTitle } from '../chats/store';
import { memoryKeys } from './helpers';

const MODEL = { provider: 'openai', baseUrl: 'https://api.openai.com/v1', model: 'gpt-test' };
const CHAT = 'dc_abcdefgh12';
const usage = {
  inputTokens: { total: 10, noCache: 10, cacheRead: undefined, cacheWrite: undefined },
  outputTokens: { total: 20, text: 20, reasoning: undefined },
};

type Part = Record<string, unknown>;
const textParts = (words: string, id = 't1'): Part[] => [
  { type: 'text-start', id },
  ...words.split(/(?<= )/).map(delta => ({ type: 'text-delta', id, delta })),
  { type: 'text-end', id },
];
const finish = (reason: 'stop' | 'tool-calls'): Part => ({
  type: 'finish',
  finishReason: { unified: reason, raw: reason },
  usage,
});
const toolCall = (toolName: string, input: unknown): Part => ({
  type: 'tool-call',
  toolCallId: `call-${toolName}`,
  toolName,
  input: JSON.stringify(input),
});

function stream(parts: Part[], hang = false, signal?: AbortSignal) {
  return {
    stream: new ReadableStream({
      start(controller) {
        controller.enqueue({ type: 'stream-start', warnings: [] });
        for (const part of parts) controller.enqueue(part);
        if (!hang) {
          controller.close();
          return;
        }
        signal?.addEventListener('abort', () => controller.error(new DOMException('Aborted', 'AbortError')));
      },
    }),
  };
}

function setup(model: MockLanguageModelV4) {
  const store = new AvaStore(':memory:');
  const chats = new ChatsStore(store.database);
  const assistant = new Assistant({
    store,
    chats,
    keys: memoryKeys(),
    capabilities: new Capabilities(),
    fetch: (async () => new Response('')) as unknown as typeof fetch,
    modelFor: () => model,
  });
  return { store, chats, assistant };
}

describe('ChatsStore', () => {
  it('lists, names, pins, searches, rewinds and deletes the window chats only', () => {
    const store = new AvaStore(':memory:');
    const chats = new ChatsStore(store.database);
    store.add('dc_aaaaaaaa01', { role: 'user', text: 'Plan my trip to Accra', at: 1 });
    store.add('dc_aaaaaaaa01', { role: 'assistant', text: 'Here is a plan.', at: 2 });
    store.add('dc_bbbbbbbb02', { role: 'user', text: 'Invoices for March', at: 3 });
    store.add('wa_owner', { role: 'user', text: 'WhatsApp words', at: 4 });
    expect(chats.list().map(chat => chat.id)).toEqual(['dc_bbbbbbbb02', 'dc_aaaaaaaa01']);
    expect(chats.list()[1].title).toBe('Plan my trip to Accra');

    chats.pin('dc_aaaaaaaa01', true);
    chats.rename('dc_aaaaaaaa01', '  Accra   trip ');
    expect(chats.list()[0]).toMatchObject({ id: 'dc_aaaaaaaa01', title: 'Accra trip', pinned: true });
    // Words from any message find the chat, every word must match
    expect(chats.list('plan').map(chat => chat.id)).toEqual(['dc_aaaaaaaa01']);
    expect(chats.list('march invoices').map(chat => chat.id)).toEqual(['dc_bbbbbbbb02']);
    expect(chats.list('march accra')).toEqual([]);

    const [first] = chats.messages('dc_aaaaaaaa01');
    expect(chats.rewind('dc_aaaaaaaa01', first.id + 1)).toBe(1);
    expect(chats.messages('dc_aaaaaaaa01').map(message => message.text)).toEqual(['Plan my trip to Accra']);
    expect(chats.delete('dc_aaaaaaaa01')).toBe(true);
    expect(chats.list().map(chat => chat.id)).toEqual(['dc_bbbbbbbb02']);
    expect(store.history('wa_owner')).toHaveLength(1);
  });

  it('lists from its own index, never reading the messages themselves', () => {
    const store = new AvaStore(':memory:');
    const chats = new ChatsStore(store.database);
    // A second store on the same database (Ava Brain makes one per start) keeps the one index
    new ChatsStore(store.database);
    store.add('dc_cccccccc03', { role: 'user', text: 'Hello', at: 5 });
    store.add('dc_cccccccc03', { role: 'assistant', text: 'Hi', at: 6 });
    expect(chats.list()).toMatchObject([{ id: 'dc_cccccccc03', title: 'Hello', messages: 2, updatedAt: 6 }]);
    const plan = (
      store.database
        .prepare(
          `EXPLAIN QUERY PLAN SELECT m.conversation, MAX(m.at), COUNT(*), MAX(m.source) FROM messages m INDEXED BY messages_chat_list GROUP BY m.conversation`,
        )
        .all() as { detail: string }[]
    ).map(row => row.detail);
    expect(plan.join(' ')).toContain('COVERING INDEX messages_chat_list');
  });

  it('drops a summary that covered a rewound message', () => {
    const store = new AvaStore(':memory:');
    const chats = new ChatsStore(store.database);
    store.add(CHAT, { role: 'user', text: 'one', at: 1 });
    store.add(CHAT, { role: 'assistant', text: 'two', at: 2 });
    const [one, two] = chats.messages(CHAT);
    chats.setSummary(CHAT, { text: 'He said one.', upTo: two.id, tainted: false, at: 3 });
    expect(chats.unsummarised(CHAT)).toEqual([]);
    chats.rewind(CHAT, one.id);
    expect(chats.summary(CHAT)).toBeNull();
  });

  it('names a chat after his first words', () => {
    expect(defaultTitle('')).toBe('New chat');
    expect(defaultTitle('a '.repeat(60)).length).toBeLessThanOrEqual(48);
  });
});

describe('A window chat turn', () => {
  it('streams words and tool steps, and keeps both with the answer', async () => {
    let seen: unknown = null;
    const model = new MockLanguageModelV4({
      doStream: [
        stream([...textParts('Let me check. '), toolCall('current_time', {}), finish('tool-calls')]),
        stream([...textParts('It is late.', 't2'), finish('stop')]),
      ],
    });
    const { chats, assistant } = setup(model);
    await assistant.setModel(MODEL, 'sk-test');
    const turn = assistant.answer(CHAT, 'What time is it?');
    // The live turn is there while it runs
    await new Promise(resolve => setTimeout(resolve, 0));
    seen = assistant.live.get(CHAT);
    expect(await turn).toBe('It is late.');
    expect(seen).not.toBeUndefined();
    expect(assistant.live.get(CHAT)).toBeNull();
    const [asked, answered] = chats.messages(CHAT);
    expect(asked).toMatchObject({ role: 'user', text: 'What time is it?' });
    expect(answered.tools).toEqual([expect.objectContaining({ name: 'current_time', ok: true })]);
    expect(answered.tools[0].output).toContain('now');
  });

  it('stops when he says so, keeping what was said', async () => {
    const model = new MockLanguageModelV4({
      doStream: async ({ abortSignal }) => stream(textParts('Here is the start '), true, abortSignal) as never,
    });
    const { chats, assistant } = setup(model);
    await assistant.setModel(MODEL, 'sk-test');
    const turn = assistant.answer(CHAT, 'Write a long essay');
    // One waiting behind it does not start
    const waiting = assistant.answer(CHAT, 'And another').catch(error => (error as Error).message);
    for (let i = 0; i < 20 && !assistant.live.get(CHAT)?.parts.length; i++) {
      await new Promise(resolve => setTimeout(resolve, 5));
    }
    expect(assistant.live.get(CHAT)?.phase).toBe('answering');
    expect(assistant.stop(CHAT)).toBe(2);
    const answer = await turn;
    expect(answer).toContain('Here is the start');
    expect(answer).toContain(STOPPED_NOTE);
    expect(await waiting).toMatch(/stopped this before/);
    expect(chats.messages(CHAT).map(message => message.role)).toEqual(['user', 'assistant']);
    expect(assistant.busyWith(CHAT)).toBe(false);
  });

  it('ends a compact he stops, so the chat is free again', async () => {
    const model = new MockLanguageModelV4({
      doGenerate: async ({ abortSignal }) =>
        new Promise((_, reject) =>
          abortSignal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError'))),
        ) as never,
    });
    const { store, assistant } = setup(model);
    await assistant.setModel(MODEL, 'sk-test');
    for (let i = 0; i < 6; i++) {
      store.add(CHAT, { role: i % 2 ? 'assistant' : 'user', text: `line ${i}`, at: 1000 + i, tainted: false });
    }
    const work = assistant.compact(CHAT).catch(error => (error as Error).name);
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(assistant.busyWith(CHAT)).toBe(true);
    expect(assistant.stop(CHAT)).toBe(1);
    expect(await work).toMatch(/Abort/);
    expect(assistant.busyWith(CHAT)).toBe(false);
  });

  it('uses the chat’s own model when he chose one', async () => {
    const used: string[] = [];
    const model = new MockLanguageModelV4({ doStream: [stream([...textParts('Hi.'), finish('stop')])] });
    const store = new AvaStore(':memory:');
    const chats = new ChatsStore(store.database);
    const assistant = new Assistant({
      store,
      chats,
      keys: memoryKeys(),
      capabilities: new Capabilities(),
      fetch: (async () => new Response('')) as unknown as typeof fetch,
      modelFor: config => {
        used.push(config.model);
        return model;
      },
    });
    await assistant.setModel(MODEL, 'sk-test');
    chats.setModel(CHAT, 'gpt-small');
    await assistant.answer(CHAT, 'hi');
    expect(used).toEqual(['gpt-small']);
  });

  it('summarises a long chat before answering, and reads the summary instead', async () => {
    const model = new MockLanguageModelV4({
      doGenerate: [
        {
          content: [{ type: 'text', text: 'He is planning a trip.' }],
          finishReason: { unified: 'stop', raw: 'stop' },
          usage,
          warnings: [],
        },
      ],
      doStream: [stream([...textParts('Sure.'), finish('stop')])],
    });
    const { store, chats, assistant } = setup(model);
    await assistant.setModel(MODEL, 'sk-test');
    const long = 'x'.repeat(Math.ceil(COMPACT_CHARS / 10));
    for (let i = 0; i < 12; i++) {
      store.add(CHAT, { role: i % 2 ? 'assistant' : 'user', text: `${i} ${long}`, at: i });
    }
    expect(needsCompact(chats.unsummarised(CHAT))).toBe(true);
    await assistant.answer(CHAT, 'Go on');
    expect(chats.summary(CHAT)?.text).toBe('He is planning a trip.');
    const prompt = JSON.stringify(model.doStreamCalls.at(-1)!.prompt);
    expect(prompt).toContain('He is planning a trip.');
    expect(prompt).not.toContain('"0 xxx');
    // Every message is still shown
    expect(chats.messages(CHAT)).toHaveLength(14);
  });

  it('gives the model his files and pictures, and holds the turn to the outside-content rules', async () => {
    const model = new MockLanguageModelV4({ doStream: [stream([...textParts('Read it.'), finish('stop')])] });
    const { chats, assistant } = setup(model);
    await assistant.setModel(MODEL, 'sk-test');
    await assistant.answer(CHAT, 'Summarise this', undefined, [
      { kind: 'text', name: 'notes.txt', mime: 'text/plain', size: 5, content: 'hello' },
      { kind: 'image', name: 'shot.png', mime: 'image/png', size: 4, content: 'iVBORw==' },
    ]);
    const prompt = JSON.stringify(model.doStreamCalls[0].prompt);
    expect(prompt).toContain('<attached_file name=\\"notes.txt\\">');
    expect(prompt).toContain('image/png');
    const [asked] = chats.messages(CHAT);
    expect(asked.attachments).toEqual([
      { kind: 'text', name: 'notes.txt', mime: 'text/plain', size: 5 },
      { kind: 'image', name: 'shot.png', mime: 'image/png', size: 4 },
    ]);
    // A later turn reads the picture by name only
    expect(withFiles('again', chats.attachments(asked.id), false)).toContain('[He attached a picture: shot.png]');
  });
});

describe('chat routes', () => {
  it('sends with an attachment, lists, reads, renames, pins and deletes through the window’s token', async () => {
    const { startTestBrain } = await import('./helpers');
    const { DESKTOP_CHATS_ROUTES, DESKTOP_ROUTES } = await import('@protocol');
    const model = new MockLanguageModelV4({ doStream: [stream([...textParts('Got it.'), finish('stop')])] });
    const test = await startTestBrain({ assistantModelFor: () => model });
    try {
      const token = test.brain.desktopToken;
      const call = async (path: string, body: unknown) => {
        const response = await test.api(path, { method: 'POST', origin: null, token, body: JSON.stringify(body) });
        return { status: response.status, body: (await response.json()) as Record<string, unknown> };
      };
      await call(DESKTOP_ROUTES.modelSet, { requestId: 'req-model1', model: MODEL, key: 'sk-test' });
      const sent = await call(DESKTOP_CHATS_ROUTES.send, {
        requestId: 'req-send01',
        chatId: CHAT,
        text: 'Read this',
        attachments: [{ kind: 'text', name: 'a.txt', mime: 'text/plain', size: 2, content: 'hi' }],
      });
      expect(sent.status).toBe(200);
      // A picture that is not base64 is refused
      const bad = await call(DESKTOP_CHATS_ROUTES.send, {
        requestId: 'req-send02',
        chatId: CHAT,
        text: '',
        attachments: [{ kind: 'image', name: 'a.png', mime: 'image/png', size: 2, content: '<svg>' }],
      });
      expect(bad.status).toBe(400);
      for (let i = 0; i < 50; i++) {
        const live = await call(DESKTOP_CHATS_ROUTES.live, { chatId: CHAT });
        if (!live.body.busy) break;
        await new Promise(resolve => setTimeout(resolve, 20));
      }
      const list = await call(DESKTOP_CHATS_ROUTES.list, { query: '' });
      expect(list.body.chats).toEqual([expect.objectContaining({ id: CHAT, title: 'Read this', messages: 2 })]);
      await call(DESKTOP_CHATS_ROUTES.rename, { requestId: 'req-name01', chatId: CHAT, title: 'Notes' });
      await call(DESKTOP_CHATS_ROUTES.pin, { requestId: 'req-pin001', chatId: CHAT, pinned: true });
      const got = await call(DESKTOP_CHATS_ROUTES.get, { chatId: CHAT });
      expect(got.body.chat).toMatchObject({ title: 'Notes', pinned: true, busy: false });
      expect((got.body.chat as { messages: { attachments: unknown[] }[] }).messages[0].attachments).toEqual([
        { kind: 'text', name: 'a.txt', mime: 'text/plain', size: 2 },
      ]);
      // A web page cannot reach them
      const web = await test.api(DESKTOP_CHATS_ROUTES.list, {
        method: 'POST',
        origin: 'https://evil.example',
        token,
        body: '{}',
      });
      expect(web.status).toBe(403);
      await call(DESKTOP_CHATS_ROUTES.remove, { requestId: 'req-del001', chatId: CHAT });
      expect((await call(DESKTOP_CHATS_ROUTES.list, { query: '' })).body.chats).toEqual([]);
    } finally {
      await test.stop();
    }
  });
});

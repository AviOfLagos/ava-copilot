import { MockLanguageModelV4 } from 'ai/test';
import { describe, expect, it } from 'vitest';
import { Activity, missingCapability, requestTitle } from '../activity/record';
import type { DataStore } from '../data/store';
import { waitingView } from '../data/views';

/**
 * Nothing he does with Ava is lost (#434), end to end through a started Ava Brain and the window's own routes, with a
 * scripted model and made-up words only: a hands-free conversation is a chat in his history, an answer is kept while
 * the window looks elsewhere, a request is a task and a Today entry, and what she cannot do is in his Inbox.
 */

const MODEL = { provider: 'openai', baseUrl: 'https://api.openai.com/v1', model: 'gpt-test' };
const usage = {
  inputTokens: { total: 10, noCache: 10, cacheRead: undefined, cacheWrite: undefined },
  outputTokens: { total: 20, text: 20, reasoning: undefined },
};
type Part = Record<string, unknown>;
const textParts = (words: string, id = 't1'): Part[] => [
  { type: 'text-start', id },
  { type: 'text-delta', id, delta: words },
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
const stream = (parts: Part[], delayMs = 0) => ({
  stream: new ReadableStream({
    async start(controller) {
      controller.enqueue({ type: 'stream-start', warnings: [] });
      if (delayMs) await new Promise(resolve => setTimeout(resolve, delayMs));
      for (const part of parts) controller.enqueue(part);
      controller.close();
    },
  }),
});

async function brainWith(model: MockLanguageModelV4) {
  const { startTestBrain } = await import('./helpers');
  const test = await startTestBrain({ assistantModelFor: () => model });
  const token = test.brain.desktopToken;
  const call = async (path: string, body: unknown) => {
    const response = await test.api(path, { method: 'POST', origin: null, token, body: JSON.stringify(body) });
    // Replies are read loosely here: each check below names the fields it expects
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    return { status: response.status, body: (await response.json()) as Record<string, any> };
  };
  const { DESKTOP_ROUTES } = await import('@protocol');
  await call(DESKTOP_ROUTES.modelSet, { requestId: 'req-model1', model: MODEL, key: 'sk-test' });
  const settled = async (chatId: string) => {
    const { DESKTOP_CHATS_ROUTES } = await import('@protocol');
    for (let i = 0; i < 200; i++) {
      const live = await call(DESKTOP_CHATS_ROUTES.live, { chatId });
      if (!live.body.busy) return;
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    throw new Error('The turn did not end.');
  };
  const midnight = () => {
    const day = new Date();
    day.setHours(0, 0, 0, 0);
    return day.getTime();
  };
  return { test, call, settled, midnight };
}

describe('what Ava did and needs (#434)', () => {
  it('keeps a hands-free conversation as a chat in his history, marked as said aloud, found by search', async () => {
    const { DESKTOP_CHATS_ROUTES, DESKTOP_TODAY_ROUTES } = await import('@protocol');
    const { test, call, midnight } = await brainWith(new MockLanguageModelV4({ doStream: [] }));
    try {
      const chatId = 'dc_voice0000001';
      const kept = await call(DESKTOP_CHATS_ROUTES.voice, {
        requestId: 'req-voice01',
        chatId,
        lines: [
          { role: 'user', text: 'What should I pack for the Lisbon trip' },
          { role: 'assistant', text: 'A light jacket and walking shoes.' },
        ],
      });
      expect(kept).toMatchObject({ status: 200, body: { ok: true, kept: 2 } });
      const list = await call(DESKTOP_CHATS_ROUTES.list, { query: '' });
      expect(list.body.chats).toEqual([
        expect.objectContaining({ id: chatId, title: 'What should I pack for the Lisbon trip', voice: true }),
      ]);
      // Her words find it too
      expect((await call(DESKTOP_CHATS_ROUTES.list, { query: 'walking shoes' })).body.chats).toHaveLength(1);
      const got = await call(DESKTOP_CHATS_ROUTES.get, { chatId });
      expect(got.body.chat.messages).toEqual([
        expect.objectContaining({ role: 'user', text: 'What should I pack for the Lisbon trip', via: 'voice' }),
        expect.objectContaining({ role: 'assistant', text: 'A light jacket and walking shoes.', via: 'voice' }),
      ]);
      // A conversation that starts by voice is filed where he started it, as a typed one is
      await call(DESKTOP_CHATS_ROUTES.voice, {
        requestId: 'req-voice03',
        chatId: 'dc_voice0000002',
        workspaceId: 'ws_trips',
        lines: [{ role: 'user', text: 'Book the Porto ferry' }],
      });
      expect((await call(DESKTOP_CHATS_ROUTES.list, { query: '', workspace: 'ws_trips' })).body.chats).toEqual([
        expect.objectContaining({ id: 'dc_voice0000002', voice: true }),
      ]);
      // It counts on Today as something he asked
      const today = await call(DESKTOP_TODAY_ROUTES.read, { dayStart: midnight() });
      expect(today.body.asks.app).toBe(2);
      // A chat id that is not a window chat is refused
      const bad = await call(DESKTOP_CHATS_ROUTES.voice, {
        requestId: 'req-voice02',
        chatId: 'wa:owner',
        lines: [{ role: 'user', text: 'x' }],
      });
      expect(bad.status).toBe(400);
    } finally {
      await test.stop();
    }
  });

  it('keeps the whole answer while the window reads nothing (he is on another page), and marks a spoken send', async () => {
    const { DESKTOP_CHATS_ROUTES } = await import('@protocol');
    const model = new MockLanguageModelV4({
      doStream: [stream([...textParts('Your week is clear after Thursday.'), finish('stop')], 300)],
    });
    const { test, call, settled } = await brainWith(model);
    try {
      const chatId = 'dc_away00000001';
      await call(DESKTOP_CHATS_ROUTES.send, { requestId: 'req-send01', chatId, text: 'How is my week', voice: true });
      // No reads while the answer is written: he went to Tasks
      await new Promise(resolve => setTimeout(resolve, 400));
      await settled(chatId);
      const got = await call(DESKTOP_CHATS_ROUTES.get, { chatId });
      expect(got.body.chat.messages).toEqual([
        expect.objectContaining({ role: 'user', text: 'How is my week', via: 'voice' }),
        expect.objectContaining({ role: 'assistant', text: 'Your week is clear after Thursday.' }),
      ]);
    } finally {
      await test.stop();
    }
  });

  it('makes a request a task of hers and an entry on Today; plain talk is only the chat', async () => {
    const { DESKTOP_CHATS_ROUTES, DESKTOP_TODAY_ROUTES, DESKTOP_WORK_ROUTES } = await import('@protocol');
    const model = new MockLanguageModelV4({
      doStream: [
        stream([toolCall('add_task', { title: 'Send the invoice to Acme' }), finish('tool-calls')]),
        stream([...textParts('Added it to your list.'), finish('stop')]),
        stream([...textParts('Hello! How can I help?'), finish('stop')]),
      ],
    });
    const { test, call, settled, midnight } = await brainWith(model);
    try {
      const chatId = 'dc_task00000001';
      await call(DESKTOP_CHATS_ROUTES.send, {
        requestId: 'req-send01',
        chatId,
        text: 'Remind me to send the invoice to Acme',
      });
      await settled(chatId);
      await call(DESKTOP_CHATS_ROUTES.send, { requestId: 'req-send02', chatId, text: 'Hi Ava' });
      await settled(chatId);
      const tasks = (await call(DESKTOP_WORK_ROUTES.tasksList, {})).body.tasks as Record<string, unknown>[];
      expect(tasks.filter(task => task.from === 'chat')).toEqual([
        expect.objectContaining({
          title: 'Remind me to send the invoice to Acme',
          status: 'done',
          source: 'ava',
          from: 'chat',
        }),
      ]);
      const today = await call(DESKTOP_TODAY_ROUTES.read, { dayStart: midnight() });
      expect(today.body.done).toEqual([
        expect.objectContaining({ title: 'Remind me to send the invoice to Acme', status: 'done', chatId }),
      ]);
      expect(today.body.asks.app).toBe(2);
      expect(today.body.steps).toBe(1);
    } finally {
      await test.stop();
    }
  });

  it('puts what she cannot do in his Inbox: once when she says so, once when she files it herself', async () => {
    const { DESKTOP_CHATS_ROUTES, DESKTOP_WORK_ROUTES } = await import('@protocol');
    const model = new MockLanguageModelV4({
      doStream: [
        // She only says it
        stream([...textParts("I can't open issues on GitHub. GitHub isn't connected to me yet."), finish('stop')]),
        // She files it herself, then says it
        stream([
          toolCall('need_from_avi', { what: 'Notion connected', why: 'to read the roadmap page he asked for' }),
          finish('tool-calls'),
        ]),
        stream([...textParts("I can't read Notion: it is not connected. It is in your Inbox."), finish('stop')]),
        // A refusal that is not about a missing capability files nothing
        stream([...textParts("I can't promise that will work."), finish('stop')]),
      ],
    });
    const { test, call, settled } = await brainWith(model);
    try {
      const chatId = 'dc_need00000001';
      for (const [n, text] of [
        'Open an issue about the login bug',
        'Read the roadmap page',
        'Will it work',
      ].entries()) {
        await call(DESKTOP_CHATS_ROUTES.send, { requestId: `req-send0${n}`, chatId, text });
        await settled(chatId);
      }
      const inbox = await call(DESKTOP_WORK_ROUTES.inboxList, {});
      const needs = (inbox.body.items as Record<string, string>[]).filter(item => item.kind === 'need');
      expect(needs).toHaveLength(2);
      expect(needs).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ title: 'Ava needs Notion connected', chatId, status: 'unread', from: 'Ava' }),
          expect.objectContaining({ chatId, body: expect.stringContaining('Open an issue about the login bug') }),
        ]),
      );
      expect(needs.find(item => item.title !== 'Ava needs Notion connected')?.title).toMatch(/GitHub/);
      // The request she could not do is a task still open
      const tasks = (await call(DESKTOP_WORK_ROUTES.tasksList, {})).body.tasks as Record<string, unknown>[];
      expect(tasks).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ title: 'Open an issue about the login bug', status: 'open' }),
          expect.objectContaining({ title: 'Read the roadmap page', status: 'open' }),
        ]),
      );
      expect(tasks).toHaveLength(2);
      // He marks one done: it changes here at once
      const done = await call(DESKTOP_WORK_ROUTES.inboxSet, { id: needs[0].id, status: 'done' });
      expect(done.status).toBe(200);
      const after = (await call(DESKTOP_WORK_ROUTES.inboxList, {})).body.items as Record<string, string>[];
      expect(after.find(item => item.id === needs[0].id)?.status).toBe('done');
    } finally {
      await test.stop();
    }
  });
});

describe('activity words', () => {
  it('tells a missing capability from any other "I can’t"', () => {
    expect(missingCapability("I can't use GitHub. It isn't connected.")).toBe(
      "I can't use GitHub. It isn't connected.",
    );
    expect(missingCapability('I don’t have access to your calendar.')).toMatch(/calendar/);
    expect(missingCapability('Sorry, I cannot do that without a Slack token.')).toMatch(/Slack token/);
    expect(missingCapability("I can't promise that.")).toBeNull();
    expect(missingCapability('Here is the summary you asked for.')).toBeNull();
    expect(requestTitle(`  ${'word '.repeat(60)}`).length).toBeLessThanOrEqual(120);
  });

  it('files nothing for good news or an ordinary "I can’t", and hears the contractions', () => {
    for (const answer of [
      'Slack is connected, so I posted the summary.',
      'Your Gmail and GitHub accounts are connected and working.',
      "I can't find any meeting with Sam today. Want me to check your other account?",
      "I can't recommend that. You should set up two-factor first.",
      "I don't have any notes on that account yet.",
    ]) {
      expect(missingCapability(answer), answer).toBeNull();
    }
    for (const answer of [
      "I'm unable to open Linear: it's not connected.",
      'I’m not able to post there because I have no Slack access.',
      "I couldn't open the repo. GitHub isn't connected yet.",
      "I don't have a GitHub connection.",
    ]) {
      expect(missingCapability(answer), answer).not.toBeNull();
    }
  });

  it('leaves a stopped turn open, and files no need from a turn with outside content', () => {
    const items: {
      id: string;
      kind: string;
      title: string;
      text: string;
      source: string;
      facts: Record<string, string>;
      updatedAt: number;
    }[] = [];
    const data = {
      list: (kind: string) => items.filter(item => item.kind === kind),
      addOwn: (kind: string, title: string, text: string, facts: Record<string, string>, at: number) => {
        const item = { id: `ava-${items.length}`, kind, title, text, source: 'ava', facts, updatedAt: at };
        items.push(item);
        return item;
      },
      updateOwn: () => undefined,
    } as unknown as DataStore;
    const activity = new Activity(data);
    const base = { chatId: 'dc_test', failed: false, startedAt: 1, at: 2 };
    activity.turnEnded({
      ...base,
      request: 'Tidy the notes',
      answer: 'Done half.\n\n(Stopped)',
      tools: [{ name: 'browser_task', ok: true }],
      stopped: true,
    });
    expect(items.find(item => item.kind === 'tasks')?.facts.status).toBe('todo');
    activity.turnEnded({
      ...base,
      request: 'Read that page',
      answer: "I can't open GitHub. It isn't connected.",
      tools: [],
      outside: true,
    });
    expect(items.some(item => item.kind === 'inbox')).toBe(false);
  });

  it('files one Inbox item for a connection that stopped, which opens Connections, and closes it once it works', () => {
    const items: {
      id: string;
      kind: string;
      title: string;
      text: string;
      source: string;
      facts: Record<string, string>;
      updatedAt: number;
    }[] = [];
    const data = {
      list: (kind: string) => items.filter(item => item.kind === kind),
      addOwn: (kind: string, title: string, text: string, facts: Record<string, string>, at: number) => {
        const item = { id: `ava-${items.length}`, kind, title, text, source: 'ava', facts, updatedAt: at };
        items.push(item);
        return item;
      },
      updateOwn: (_kind: string, id: string, change: { text?: string; facts?: Record<string, string> }, at: number) => {
        const item = items.find(entry => entry.id === id)!;
        Object.assign(item, { ...change, updatedAt: at });
        return item;
      },
    } as unknown as DataStore;
    const activity = new Activity(data);
    const id = activity.connectionDropped('docker', 'Docker', 'Docker is not running.', 1);
    // Filed again while open: the same item, not a second one
    expect(activity.connectionDropped('docker', 'Docker', 'Still not running.', 2)).toBe(id);
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({
      title: 'Docker stopped working',
      text: 'Still not running. Open Connections to fix it.',
      facts: { kind: 'need', place: 'connections', connection: 'docker', status: 'unread' },
    });
    activity.connectionBack(id, 3);
    expect(items[0].facts.status).toBe('done');
    // It drops again later: a new item
    expect(activity.connectionDropped('docker', 'Docker', 'Down again.', 4)).not.toBe(id);
  });

  it('shows a request waiting in a chat as an Inbox row that opens that chat', () => {
    expect(
      waitingView({
        id: 'int_1',
        chatId: 'dc_abc12345678',
        kind: 'approval',
        title: 'Send the email to Sam?',
        createdAt: 5,
        expiresAt: 10,
      }),
    ).toMatchObject({ id: 'int:int_1', kind: 'request', chatId: 'dc_abc12345678', title: 'Ava waits for your OK' });
  });
});

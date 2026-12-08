import { MockLanguageModelV4 } from 'ai/test';
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { Capabilities } from '../assistant/capabilities/capability';
import { Assistant } from '../assistant/loop';
import { AvaStore } from '../assistant/store';
import { ChatsStore } from '../chats/store';
import { RUNS_KEPT, RunLog } from '../runs/store';
import type { NewRun } from '../runs/store';
import { memoryKeys } from './helpers';

type MockResult = Awaited<ReturnType<MockLanguageModelV4['doGenerate']>>;
const usage = {
  inputTokens: { total: 10, noCache: 10, cacheRead: undefined, cacheWrite: undefined },
  outputTokens: { total: 20, text: 20, reasoning: undefined },
};
const text = (words: string): MockResult => ({
  content: [{ type: 'text', text: words }],
  finishReason: { unified: 'stop', raw: 'stop' },
  usage,
  warnings: [],
});
const call = (toolName: string, input: unknown): MockResult => ({
  content: [{ type: 'tool-call', toolCallId: `call-${toolName}`, toolName, input: JSON.stringify(input) }],
  finishReason: { unified: 'tool-calls', raw: 'tool_calls' },
  usage,
  warnings: [],
});
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const asStream = (result: MockResult): any => ({
  stream: new ReadableStream({
    start(controller) {
      controller.enqueue({ type: 'stream-start', warnings: [] });
      for (const part of result.content) {
        if (part.type === 'text') {
          controller.enqueue({ type: 'text-start', id: 't' });
          controller.enqueue({ type: 'text-delta', id: 't', delta: part.text });
          controller.enqueue({ type: 'text-end', id: 't' });
        } else controller.enqueue(part);
      }
      controller.enqueue({ type: 'finish', finishReason: result.finishReason, usage: result.usage });
      controller.close();
    },
  }),
});

const MODEL = { provider: 'openai', baseUrl: 'https://api.openai.com/v1', model: 'gpt-test' };
const CHAT = 'dc_abcdefgh12';

const entry = (over: Partial<NewRun> = {}): NewRun => ({
  at: 1000,
  kind: 'chat',
  provider: 'openai',
  model: 'gpt-test',
  tokensIn: 10,
  tokensOut: 5,
  ms: 900,
  outcome: 'done',
  failure: null,
  steps: 1,
  retries: 0,
  retryWhy: null,
  ...over,
});

function assistantWith(model: MockLanguageModelV4, withChats = false) {
  const store = new AvaStore(':memory:');
  const runs = new RunLog(store.database);
  const assistant = new Assistant({
    store,
    keys: memoryKeys(),
    capabilities: new Capabilities(),
    fetch: (async () => new Response('')) as unknown as typeof fetch,
    modelFor: () => model,
    runLog: runs,
    ...(withChats ? { chats: new ChatsStore(store.database) } : {}),
  });
  return { assistant, runs };
}

describe('the local run log (#179)', () => {
  it('keeps runs newest first with totals, and cleans what it cannot read', () => {
    const log = new RunLog(new DatabaseSync(':memory:'));
    log.add(entry());
    log.add(entry({ at: 2000, outcome: 'failed', failure: 'quota', tokensIn: null, tokensOut: null }));
    expect(log.list(10).map(run => run.at)).toEqual([2000, 1000]);
    expect(log.list(10)[0]).toMatchObject({ outcome: 'failed', failure: 'quota', tokensIn: null });
    expect(log.totals()).toEqual({ runs: 2, failed: 1, tokensIn: 10, tokensOut: 5, since: 1000 });
  });

  it('keeps at most RUNS_KEPT lines and nothing older than 90 days', () => {
    const log = new RunLog(new DatabaseSync(':memory:'));
    const day = 24 * 60 * 60_000;
    log.add(entry({ at: 0 }));
    for (let i = 0; i < RUNS_KEPT + 10; i++) log.add(entry({ at: 100 * day + i }));
    log.prune(100 * day + RUNS_KEPT + 10);
    const all = log.list(RUNS_KEPT + 100);
    expect(all).toHaveLength(RUNS_KEPT);
    expect(all.every(run => run.at >= 100 * day)).toBe(true);
  });

  it('logs a WhatsApp turn with its steps and tokens, and none of its words', async () => {
    const model = new MockLanguageModelV4({ doGenerate: [call('recall', { query: 'bank' }), text('Your bank is X.')] });
    const { assistant, runs } = assistantWith(model);
    await assistant.setModel(MODEL, 'sk-test');
    await assistant.answer('wa:me', 'What is my secret bank?');
    const [run] = runs.list(5);
    expect(run).toMatchObject({
      kind: 'whatsapp',
      provider: 'openai',
      model: 'gpt-test',
      tokensIn: 20,
      tokensOut: 40,
      steps: 2,
      outcome: 'done',
      failure: null,
      retries: 0,
    });
    expect(JSON.stringify(runs.list(5))).not.toMatch(/secret bank|Your bank|wa:me/);
  });

  it('logs a window chat’s streamed turn, and a failed one with its class', async () => {
    const model = new MockLanguageModelV4({ doStream: [text('Hello.')].map(asStream) });
    const { assistant, runs } = assistantWith(model, true);
    await assistant.setModel(MODEL, 'sk-test');
    await assistant.answer(CHAT, 'Hi');
    expect(runs.list(5)[0]).toMatchObject({ kind: 'chat', tokensIn: 10, tokensOut: 20, steps: 1, outcome: 'done' });

    const refused = new MockLanguageModelV4({
      doGenerate: async () => {
        throw Object.assign(new Error('no'), { name: 'AI_APICallError', statusCode: 401 });
      },
    });
    const failing = assistantWith(refused);
    await failing.assistant.setModel(MODEL, 'sk-test');
    await expect(failing.assistant.answer('wa:me', 'Hi')).rejects.toThrow();
    expect(failing.runs.list(5)[0]).toMatchObject({ kind: 'whatsapp', outcome: 'failed', failure: 'key' });
  });

  it('logs an abort that was not his Stop as a timeout, and his Stop as stopped', async () => {
    const aborted = new MockLanguageModelV4({
      doGenerate: async () => {
        throw new DOMException('The operation was aborted.', 'AbortError');
      },
    });
    const timedOut = assistantWith(aborted);
    await timedOut.assistant.setModel(MODEL, 'sk-test');
    await expect(timedOut.assistant.answer('wa:me', 'Hi')).rejects.toThrow();
    expect(timedOut.runs.list(1)[0]).toMatchObject({ outcome: 'failed', failure: 'timeout' });

    const stop = new AbortController();
    const hisStop = new MockLanguageModelV4({
      doGenerate: async () => {
        stop.abort();
        throw new DOMException('The operation was aborted.', 'AbortError');
      },
    });
    const stopped = assistantWith(hisStop);
    await stopped.assistant.setModel(MODEL, 'sk-test');
    await expect(stopped.assistant.answer('wa:me', 'Hi', stop.signal)).rejects.toThrow();
    expect(stopped.runs.list(1)[0]).toMatchObject({ outcome: 'stopped', failure: null });
  });

  it('logs a task’s run as a task, and a helper call as background', async () => {
    const model = new MockLanguageModelV4({ doGenerate: [text('Done.'), text('A summary.')] });
    const { assistant, runs } = assistantWith(model);
    await assistant.setModel(MODEL, 'sk-test');
    await assistant.runAgent({
      conversation: 'job:job_abcdefgh12',
      name: 'Ava',
      instructions: 'Read the news',
      occasion: 'His task',
      steps: 5,
    });
    await assistant.quickAnswer('Summarise', 'words');
    expect(runs.list(5).map(run => run.kind)).toEqual(['helper', 'job']);
  });
});

import { APICallError } from 'ai';
import { MockLanguageModelV4 } from 'ai/test';
import { describe, expect, it } from 'vitest';
import { Capabilities } from '../assistant/capabilities/capability';
import { noToolSupport } from '../assistant/failure';
import { Assistant } from '../assistant/loop';
import { AvaStore } from '../assistant/store';
import { ChatsStore } from '../chats/store';
import { memoryKeys } from './helpers';

const MODEL = { provider: 'ollama', baseUrl: 'http://127.0.0.1:11434/v1', model: 'small-test' };
const CHAT = 'dc_notoolschat01';
const usage = {
  inputTokens: { total: 1, noCache: 1, cacheRead: undefined, cacheWrite: undefined },
  outputTokens: { total: 1, text: 1, reasoning: undefined },
};
// What Ollama answers when a model takes no tools
const refusal = () =>
  new APICallError({
    message: 'registry.ollama.ai/library/small-test does not support tools',
    url: 'http://127.0.0.1:11434/v1/chat/completions',
    requestBodyValues: {},
    statusCode: 400,
    responseBody: '{"error":{"message":"registry.ollama.ai/library/small-test does not support tools"}}',
    isRetryable: false,
  });
const said = (words: string) => ({
  stream: new ReadableStream({
    start(controller) {
      controller.enqueue({ type: 'stream-start', warnings: [] });
      controller.enqueue({ type: 'text-start', id: 't' });
      controller.enqueue({ type: 'text-delta', id: 't', delta: words });
      controller.enqueue({ type: 'text-end', id: 't' });
      controller.enqueue({ type: 'finish', finishReason: { unified: 'stop', raw: 'stop' }, usage });
      controller.close();
    },
  }),
});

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
  return { chats, assistant };
}

describe('A model that takes no tools', () => {
  it('still answers a plain hi, and is asked without tools from then on', async () => {
    let calls = 0;
    const model = new MockLanguageModelV4({
      doStream: async () => {
        calls += 1;
        if (calls === 1) throw refusal();
        return said(calls === 2 ? 'Hi! How can I help?' : 'Still here.') as never;
      },
    });
    const { chats, assistant } = setup(model);
    await assistant.setModel(MODEL, '');
    expect(await assistant.answer(CHAT, 'hi')).toBe('Hi! How can I help?');
    // The first ask had tools, the one that answered had none and was told so
    expect(model.doStreamCalls[0].tools?.length).toBeGreaterThan(0);
    expect(model.doStreamCalls[1].tools ?? []).toEqual([]);
    expect(JSON.stringify(model.doStreamCalls[1].prompt)).toContain('cannot use tools');
    expect(chats.messages(CHAT).map(message => message.text)).toEqual(['hi', 'Hi! How can I help?']);
    // Remembered: the next turn goes without tools at once
    expect(await assistant.answer(CHAT, 'and now?')).toBe('Still here.');
    expect(calls).toBe(3);
    expect(model.doStreamCalls[2].tools ?? []).toEqual([]);
  });

  it('knows the refusal apart from other refusals', () => {
    expect(noToolSupport(refusal())).toBe(true);
    const other = new APICallError({
      message: 'Bad request',
      url: 'x',
      requestBodyValues: {},
      statusCode: 400,
      responseBody: '{"error":"invalid temperature"}',
    });
    expect(noToolSupport(other)).toBe(false);
    expect(noToolSupport(Object.assign(new Error('tool calling is not supported'), { statusCode: 500 }))).toBe(false);
    expect(noToolSupport(new Error('This model does not support function calling'))).toBe(true);
    expect(noToolSupport(new Error('tool_choice is not supported by this model'))).toBe(false);
  });
});

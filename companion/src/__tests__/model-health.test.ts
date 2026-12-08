import { afterEach, describe, expect, it, vi } from 'vitest';
import { memoryLogger } from '../log';
import { CHECK_EVERY_MS, FIRST_CHECK_MS, MODEL_HEALTH_SETTING, ModelWatch, RECHECK_MS } from '../models/health';
import type { AssistantModel } from '@protocol';

const MODEL: AssistantModel = { provider: 'openai', baseUrl: 'https://api.example.test/v1', model: 'gpt-x' };

function setup(
  answer: () => Response | Promise<Response>,
  options: { model?: AssistantModel | null; onAsk?: () => void } = {},
) {
  let now = 1_000_000;
  let setAt: number | null = 10;
  const settings = new Map<string, string>();
  const calls: { url: string; auth: string | null }[] = [];
  const log = memoryLogger();
  const watch = new ModelWatch({
    assistant: {
      model: () => ({ model: options.model === undefined ? MODEL : options.model, keySet: true }),
      modelKey: async () => 'test-key-not-real',
      modelSetAt: () => setAt,
    },
    settings: {
      setting: key => settings.get(key) ?? null,
      setSetting: (key, value) => (value === null ? settings.delete(key) : settings.set(key, value)),
    },
    fetch: (async (url: string, init?: RequestInit) => {
      calls.push({ url, auth: new Headers(init?.headers).get('authorization') });
      options.onAsk?.();
      return answer();
    }) as typeof fetch,
    log,
    now: () => now,
  });
  return {
    watch,
    calls,
    settings,
    log,
    tick: (ms: number) => (now += ms),
    setModelAt: (at: number) => (setAt = at),
  };
}

afterEach(() => vi.useRealTimers());

describe('the model’s daily check (#181)', () => {
  it('asks only the model’s own list, costs no tokens, and keeps that it answers', async () => {
    const test = setup(() => Response.json({ data: [{ id: 'gpt-x' }] }));
    const health = await test.watch.check();
    expect(test.calls).toEqual([{ url: 'https://api.example.test/v1/models', auth: 'Bearer test-key-not-real' }]);
    expect(health).toMatchObject({ answering: true, provider: 'openai', at: 1_000_000 });
  });

  it('marks a key that stopped working, in plain words, and never keeps the key or the provider’s words', async () => {
    const test = setup(() => new Response('{"error":{"message":"Incorrect API key sk-abc"}}', { status: 401 }));
    const health = await test.watch.check();
    expect(health).toMatchObject({ answering: false, message: 'The provider refused the key.' });
    const kept = test.settings.get(MODEL_HEALTH_SETTING)!;
    expect(kept).not.toContain('test-key-not-real');
    expect(kept).not.toContain('sk-abc');
    expect(test.log.lines.join('\n')).toMatch(/did not answer its daily check/);
  });

  it('forgets a check made before the model was changed, and keeps none without a model', async () => {
    const test = setup(() => new Response('', { status: 401 }));
    await test.watch.check();
    expect(test.watch.latest()?.answering).toBe(false);
    test.setModelAt(2_000_000);
    expect(test.watch.latest()).toBeNull();
    const none = setup(() => Response.json({ data: [] }), { model: null });
    expect(await none.watch.check()).toBeNull();
    expect(none.calls).toHaveLength(0);
  });

  it('a check that cannot reach the provider says so instead of failing', async () => {
    const test = setup(() => Promise.reject(new TypeError('fetch failed')));
    expect(await test.watch.check()).toMatchObject({ answering: false, message: 'Nothing answered at its address.' });
  });

  it('checks soon after start-up, then once a day, until stopped', async () => {
    vi.useFakeTimers();
    const test = setup(() => Response.json({ data: [] }));
    test.watch.start();
    await vi.advanceTimersByTimeAsync(FIRST_CHECK_MS - 1);
    expect(test.calls).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(test.calls).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(CHECK_EVERY_MS);
    expect(test.calls).toHaveLength(2);
    test.watch.stop();
    await vi.advanceTimersByTimeAsync(CHECK_EVERY_MS * 2);
    expect(test.calls).toHaveLength(2);
  });

  it('checks again after 5 and 15 minutes when the model did not answer, then daily', async () => {
    vi.useFakeTimers();
    const test = setup(() => new Response('', { status: 503 }));
    test.watch.start();
    await vi.advanceTimersByTimeAsync(FIRST_CHECK_MS);
    expect(test.calls).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(RECHECK_MS[0]);
    expect(test.calls).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(RECHECK_MS[1]);
    expect(test.calls).toHaveLength(3);
    await vi.advanceTimersByTimeAsync(RECHECK_MS[1]);
    expect(test.calls).toHaveLength(3);
    await vi.advanceTimersByTimeAsync(CHECK_EVERY_MS);
    expect(test.calls).toHaveLength(4);
    test.watch.stop();
  });

  it('drops a check overtaken by his change of model', async () => {
    let change = () => undefined as unknown;
    const test = setup(() => new Response('', { status: 401 }), { onAsk: () => change() });
    change = () => test.setModelAt(5_000_000);
    await test.watch.check();
    expect(test.settings.get(MODEL_HEALTH_SETTING)).toBeUndefined();
  });

  it('a restart during a check leaves one chain of checks', async () => {
    vi.useFakeTimers();
    const test = setup(() => Response.json({ data: [] }));
    test.watch.start();
    await vi.advanceTimersByTimeAsync(FIRST_CHECK_MS);
    test.watch.start();
    await vi.advanceTimersByTimeAsync(FIRST_CHECK_MS + CHECK_EVERY_MS);
    expect(test.calls).toHaveLength(3);
    test.watch.stop();
  });
});

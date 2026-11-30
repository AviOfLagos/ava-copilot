import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_MODEL_SETTINGS } from '@extension/storage';
import type { ModelCatalogEntry, ProviderConfig, RoleTarget, UsageEvent } from '@extension/storage';
import type { ModelsMirror, ModelsPushReply, ModelsPushRequest } from '@src/shared/lib/protocol/companion';
import { modelsMirrorSchema } from '@src/shared/lib/protocol/companion';
import {
  brainModelFor,
  buildModelsMirror,
  DEFAULT_MODELS_SYNC_STATE,
  localTargetFor,
  MIRROR_RESEND_MS,
  ModelsSync,
} from '../models-sync';
import type { ModelsSyncState } from '../models-sync';

// Made-up providers and keys only: the repo is public
const PROVIDERS: Record<string, ProviderConfig> = {
  openai: { name: 'OpenAI', type: 'openai' as never, apiKey: 'sk-never-sent', modelNames: ['gpt-test'] },
  ollama: { name: 'Ollama', type: 'ollama' as never, apiKey: '', baseUrl: 'http://localhost:11434' },
};
const entry = (providerId: string, model: string, local = false): ModelCatalogEntry => ({
  id: `${providerId}:${model}`,
  providerId,
  model,
  label: model,
  local,
  contextTokens: null,
  inputUsdPerM: local ? null : 1,
  outputUsdPerM: local ? null : 4,
  modalities: ['chat'],
  tools: true,
  health: 'ok',
  seenAt: 1,
});
const NOW = new Date('2026-11-29T12:00:00').getTime();
const event = (day: string, costUsd: number): UsageEvent => ({
  id: day + costUsd,
  at: NOW,
  day,
  providerId: 'openai',
  model: 'gpt-test',
  role: 'smart',
  sessionId: 's',
  agentId: null,
  workflowId: null,
  runId: null,
  workspaceId: null,
  inputTokens: 100,
  outputTokens: 50,
  costUsd,
});

describe('buildModelsMirror', () => {
  it('pictures providers, models that are on, roles and usage, without a key', () => {
    const mirror = buildModelsMirror({
      providers: PROVIDERS,
      catalog: [entry('openai', 'gpt-test'), entry('ollama', 'llama-test', true)],
      health: {},
      settings: { ...DEFAULT_MODEL_SETTINGS, roles: { smart: { providerId: 'ollama', model: 'llama-test' } } },
      agentModels: {},
      speechToText: null,
      dailyCostCapUsd: 5,
      today: { inputTokens: 100, outputTokens: 50, costUsd: 0.2, calls: 1, unpricedCalls: 0 },
      events: [event('2026-11-29', 0.2), event('2026-11-28', 0.1)],
      now: NOW,
    });
    expect(() => modelsMirrorSchema.parse(mirror)).not.toThrow();
    expect(JSON.stringify(mirror)).not.toContain('sk-never-sent');
    expect(mirror.providers.map(item => [item.id, item.hasKey, item.local])).toEqual([
      ['openai', true, false],
      ['ollama', false, true],
    ]);
    const smart = mirror.roles.find(item => item.role === 'smart')!;
    expect(smart.own).toEqual({ providerId: 'ollama', model: 'llama-test' });
    expect(smart.using).toEqual({ providerId: 'ollama', model: 'llama-test' });
    expect(smart.options).toEqual(expect.arrayContaining(['openai:gpt-test', 'ollama:llama-test']));
    expect(mirror.roles.find(item => item.role === 'local')!.options).toEqual(['ollama:llama-test']);
    expect(mirror.usage.days).toHaveLength(30);
    expect(mirror.usage.models).toEqual([
      { key: 'openai:gpt-test', costUsd: 0.30000000000000004, tokens: 300, calls: 2 },
    ]);
  });
});

describe('Smart and Ava’s model', () => {
  it('finds the address both ways, the same Mac whichever loopback name', () => {
    const model = brainModelFor(PROVIDERS, { providerId: 'ollama', model: 'llama-test' });
    expect(model).toEqual({ provider: 'ollama', baseUrl: 'http://localhost:11434/v1', model: 'llama-test' });
    expect(
      localTargetFor(PROVIDERS, { provider: 'ollama', baseUrl: 'http://127.0.0.1:11434/v1', model: 'qwen' }),
    ).toEqual({ providerId: 'ollama', model: 'qwen' });
    expect(
      localTargetFor(PROVIDERS, { provider: 'custom', baseUrl: 'https://models.example.com/v1', model: 'x' }),
    ).toBeNull();
  });
});

function harness(options: { smart?: RoleTarget | null; state?: Partial<ModelsSyncState> } = {}) {
  let smart: RoleTarget | null = options.smart ?? { providerId: 'openai', model: 'gpt-test' };
  let state: ModelsSyncState = { ...DEFAULT_MODELS_SYNC_STATE, ...options.state };
  let now = NOW;
  const sent: ModelsPushRequest[] = [];
  let onPush = () => {};
  let reply: ModelsPushReply = {
    ok: true,
    changes: [],
    brain: { model: null, setAt: null, providerId: null },
    tookChoice: false,
  };
  const apply = vi.fn(async () => undefined);
  const sendKey = vi.fn(async (_changeId: string, _providerId: string) => undefined);
  const setSmart = vi.fn(async (target: RoleTarget) => {
    smart = target;
  });
  const sync = new ModelsSync({
    read: async () => ({ mirror: { updatedAt: now } as unknown as ModelsMirror, providers: PROVIDERS, smart }),
    push: async request => {
      sent.push(request);
      onPush();
      return reply;
    },
    apply,
    sendKey,
    setSmart,
    getState: async () => state,
    setState: async next => {
      state = next;
    },
    now: () => now,
  });
  return {
    sync,
    sent,
    apply,
    sendKey,
    setSmart,
    state: () => state,
    setReply: (next: Partial<ModelsPushReply>) => (reply = { ...reply, ...next }),
    setLocal: (target: RoleTarget | null) => (smart = target),
    later: (ms: number) => (now += ms),
    whilePushing: (run: () => void) => (onPush = run),
  };
}

describe('ModelsSync', () => {
  it('copies nothing on the first tick, only notes both sides', async () => {
    const test = harness();
    test.setReply({
      brain: {
        model: { provider: 'ollama', baseUrl: 'http://127.0.0.1:11434/v1', model: 'q' },
        setAt: 5,
        providerId: null,
      },
    });
    await test.sync.tick();
    expect(test.sent[0].choice).toBeUndefined();
    expect(test.setSmart).not.toHaveBeenCalled();
    expect(test.state()).toMatchObject({ lastSmart: 'openai:gpt-test', lastBrainSetAt: 5 });
  });

  it('sends the picture only when it changed or a minute passed', async () => {
    const test = harness();
    await test.sync.tick();
    await test.sync.tick();
    expect(test.sent.map(request => request.mirror !== null)).toEqual([true, false]);
    test.later(MIRROR_RESEND_MS);
    await test.sync.tick();
    expect(test.sent[2].mirror).not.toBeNull();
  });

  it('sends a provider’s key only for his "use the key from Chrome", and never applies it as a change', async () => {
    const test = harness({ state: { lastSmart: 'openai:gpt-test', lastBrainSetAt: 7 } });
    test.setReply({
      changes: [
        { id: 'c1', at: 1, change: { kind: 'useKey', providerId: 'openai', model: 'gpt-test' } },
        { id: 'c2', at: 2, change: { kind: 'setting', key: 'preferLocalLight', value: false } },
      ],
      brain: { model: null, setAt: 7, providerId: null },
    });
    await test.sync.tick();
    expect(test.sendKey).toHaveBeenCalledWith('c1', 'openai');
    expect(test.apply).toHaveBeenCalledTimes(1);
    expect(test.state().ack).toEqual(['c2']);
    // No key ever goes in the picture or the push
    expect(JSON.stringify(test.sent)).not.toContain('apiKey');
  });

  it('sends a changed Smart choice over the model it last saw', async () => {
    const test = harness({ state: { lastSmart: 'openai:gpt-test', lastBrainSetAt: 7 } });
    test.setLocal({ providerId: 'ollama', model: 'llama-test' });
    test.setReply({
      tookChoice: true,
      brain: {
        model: { provider: 'ollama', baseUrl: 'http://localhost:11434/v1', model: 'llama-test' },
        setAt: 9,
        providerId: null,
      },
    });
    await test.sync.tick();
    expect(test.sent[0].choice).toEqual({
      model: { provider: 'ollama', baseUrl: 'http://localhost:11434/v1', model: 'llama-test' },
      seenSetAt: 7,
    });
    expect(test.setSmart).not.toHaveBeenCalled();
    expect(test.state()).toMatchObject({ lastSmart: 'ollama:llama-test', lastBrainSetAt: 9 });
  });

  it('follows Ava’s model when it was set in the app, also over a choice made here at the same time', async () => {
    const test = harness({ state: { lastSmart: 'openai:gpt-test', lastBrainSetAt: 7 } });
    test.setLocal({ providerId: 'openai', model: 'gpt-other' });
    test.setReply({
      tookChoice: false,
      brain: {
        model: { provider: 'ollama', baseUrl: 'http://127.0.0.1:11434/v1', model: 'qwen' },
        setAt: 8,
        providerId: null,
      },
    });
    await test.sync.tick();
    expect(test.setSmart).toHaveBeenCalledWith({ providerId: 'ollama', model: 'qwen' });
    expect(test.state().lastSmart).toBe('ollama:qwen');
    // Nothing goes back on the next tick: both agree
    await test.sync.tick();
    expect(test.sent[1].choice).toBeUndefined();
  });

  it('follows to the provider he chose in the app, and not over a choice made here meanwhile', async () => {
    const providers = { ...PROVIDERS, other: { ...PROVIDERS.ollama, name: 'Other' } };
    expect(
      localTargetFor(providers, { provider: 'ollama', baseUrl: 'http://localhost:11434/v1', model: 'q' }, 'other'),
    ).toEqual({ providerId: 'other', model: 'q' });

    const test = harness({ state: { lastSmart: 'openai:gpt-test', lastBrainSetAt: 7 } });
    test.setReply({
      tookChoice: false,
      brain: {
        model: { provider: 'ollama', baseUrl: 'http://localhost:11434/v1', model: 'q' },
        setAt: 8,
        providerId: null,
      },
    });
    // He picks another model here while the push is on its way: his later choice is kept and goes next tick
    test.whilePushing(() => test.setLocal({ providerId: 'openai', model: 'gpt-later' }));
    await test.sync.tick();
    expect(test.setSmart).not.toHaveBeenCalled();
  });

  it('makes his changes from the app and tells Ava Brain on the next push', async () => {
    const test = harness({ state: { lastSmart: 'openai:gpt-test', lastBrainSetAt: null } });
    test.setReply({ changes: [{ id: 'c1', at: 1, change: { kind: 'setting', key: 'fallbackLocal', value: false } }] });
    await test.sync.tick();
    expect(test.apply).toHaveBeenCalledWith({ kind: 'setting', key: 'fallbackLocal', value: false }, PROVIDERS);
    test.setReply({ changes: [] });
    await test.sync.tick();
    expect(test.sent[1].ack).toEqual(['c1']);
    expect(test.state().ack).toEqual([]);
  });
});

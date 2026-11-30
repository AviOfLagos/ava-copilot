import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import {
  brainAddressFor,
  DESKTOP_MODELS_ROUTES,
  desktopModelsCheckReplySchema,
  desktopModelsReplySchema,
  MODELS_ROUTES,
  modelsPushReplySchema,
} from '@protocol';
import { checkModel, listsModel, modelIds } from '../models/routes';
import { ModelsStore, USE_KEY_TTL_MS } from '../models/store';
import { mirror } from './fixtures/models';
import { startTestBrain } from './helpers';

describe('ModelsStore', () => {
  it('drops a key asked of the browser after 10 minutes, so an older or closed browser blocks nothing', () => {
    const store = new ModelsStore(new DatabaseSync(':memory:'));
    store.queue({ kind: 'useKey', providerId: 'openai', model: 'gpt-test' }, 1_000);
    store.queue({ kind: 'setting', key: 'preferLocalLight', value: true }, 1_000);
    expect(store.pending(1_000 + USE_KEY_TTL_MS - 1)).toHaveLength(2);
    expect(store.pending(1_000 + USE_KEY_TTL_MS + 1).map(item => item.change.kind)).toEqual(['setting']);
  });

  it('keeps the last picture and only the newest change per role or setting', () => {
    let ids = 0;
    const store = new ModelsStore(new DatabaseSync(':memory:'), () => `c${(ids += 1)}`);
    expect(store.mirror()).toBeNull();
    store.putMirror(mirror(), 5);
    expect(store.mirror()?.receivedAt).toBe(5);
    store.queue({ kind: 'role', role: 'smart', target: { providerId: 'openai', model: 'gpt-test' } }, 1);
    store.queue({ kind: 'setting', key: 'fallbackLocal', value: false }, 2);
    store.queue({ kind: 'role', role: 'smart', target: null }, 3);
    expect(store.pending().map(item => [item.id, item.change])).toEqual([
      ['c2', { kind: 'setting', key: 'fallbackLocal', value: false }],
      ['c3', { kind: 'role', role: 'smart', target: null }],
    ]);
    store.ack(['c2']);
    expect(store.pending().map(item => item.id)).toEqual(['c3']);
  });
});

describe('brainAddressFor', () => {
  it('gives the OpenAI-compatible address of each kind, and none for Azure', () => {
    expect(brainAddressFor('openai', null)).toEqual({ provider: 'openai', baseUrl: 'https://api.openai.com/v1' });
    expect(brainAddressFor('ollama', 'http://localhost:11434/')).toEqual({
      provider: 'ollama',
      baseUrl: 'http://localhost:11434/v1',
    });
    expect(brainAddressFor('lmstudio', 'http://localhost:1234/v1')?.baseUrl).toBe('http://localhost:1234/v1');
    expect(brainAddressFor('custom_openai', null)).toBeNull();
    expect(brainAddressFor('azure_openai', 'https://example.openai.azure.com')).toBeNull();
  });
});

describe('checkModel', () => {
  const MODEL = { provider: 'openai', baseUrl: 'https://api.example.com/v1', model: 'gpt-test' };

  it('lists the models at the address with the key, and says a refused key plainly', async () => {
    const asked: { url: string; auth: string | undefined }[] = [];
    const answer = (status: number, body: unknown) =>
      (async (url: string, init?: RequestInit) => {
        asked.push({ url, auth: (init?.headers as Record<string, string>).Authorization });
        return new Response(JSON.stringify(body), { status });
      }) as typeof fetch;
    expect(await checkModel(MODEL, 'sk-test', answer(200, { data: [{}, {}] }))).toMatchObject({
      answering: true,
      models: 2,
    });
    expect(asked[0]).toEqual({ url: 'https://api.example.com/v1/models', auth: 'Bearer sk-test' });
    const refused = await checkModel(MODEL, 'sk-test', answer(401, { error: 'sk-test is wrong' }));
    expect(refused).toMatchObject({ answering: false, message: 'The provider refused the key.' });
    expect(JSON.stringify(refused)).not.toContain('sk-test');
  });

  it('hands back the names the provider lists, and nothing else of its answer', async () => {
    const answer = (async () =>
      new Response(
        JSON.stringify({ data: [{ id: 'models/gemini-4-neon', owned_by: 'google' }, { id: 'gpt 6 <b>' }, {}] }),
      )) as unknown as typeof fetch;
    expect((await checkModel(MODEL, 'sk-test', answer)).ids).toEqual(['gemini-4-neon']);
    expect(modelIds([{ name: 'qwen3.8:27b' }, { id: 'claude-opus-5-5' }, { id: 'claude-opus-5-5' }])).toEqual([
      'qwen3.8:27b',
      'claude-opus-5-5',
    ]);
  });

  it('names its API version to Anthropic', async () => {
    let version: string | undefined;
    const answer = (async (_url: string, init?: RequestInit) => {
      version = (init?.headers as Record<string, string>)['anthropic-version'];
      return new Response('{"data":[]}');
    }) as typeof fetch;
    await checkModel({ ...MODEL, baseUrl: 'https://api.anthropic.com/v1' }, 'sk-test', answer);
    expect(version).toBe('2023-06-01');
  });

  it('says plainly when a local model is not installed', async () => {
    const ollama = { provider: 'ollama', baseUrl: 'http://127.0.0.1:11434/v1', model: 'llama3.2' };
    const listing = (names: string[]) =>
      (async () => new Response(JSON.stringify({ data: names.map(id => ({ id })) }))) as unknown as typeof fetch;
    const missing = await checkModel(ollama, null, listing(['qwen3:8b']));
    expect(missing).toMatchObject({ answering: false });
    expect(missing.message).toContain('llama3.2 is not installed at 127.0.0.1:11434');
    expect((await checkModel(ollama, null, listing(['llama3.2:latest']))).answering).toBe(true);
    expect(listsModel(['qwen3:8b'], 'qwen3')).toBe(false);
    // A cloud provider's list is paged and leaves out aliases: it never says a model is missing
    expect((await checkModel(MODEL, 'sk-test', listing(['other-model']))).answering).toBe(true);
    expect(listsModel(['models/x'.replace('models/', '')], 'models/x')).toBe(true);
  });

  it('does not call out without a key for a cloud model', async () => {
    const reply = await checkModel(MODEL, null, (() => {
      throw new Error('called');
    }) as never);
    expect(reply.answering).toBe(false);
  });
});

describe('Models routes', () => {
  let test: Awaited<ReturnType<typeof startTestBrain>>;
  afterEach(async () => test?.stop());

  const desktop = async (path: string, body: unknown = {}) =>
    test.api(path, { method: 'POST', origin: null, token: test.brain.desktopToken, body: JSON.stringify(body) });
  const push = async (body: unknown) => {
    const response = await test.api(MODELS_ROUTES.push, { method: 'POST', body: JSON.stringify(body) });
    expect(response.status).toBe(200);
    return modelsPushReplySchema.parse(await response.json());
  };
  const read = async () => desktopModelsReplySchema.parse(await (await desktop(DESKTOP_MODELS_ROUTES.read)).json());

  it('takes the browser’s main cloud model for itself when Ava has none that works, once', async () => {
    test = await startTestBrain();
    await test.pair();
    const first = await push({ mirror: mirror(), ack: [] });
    expect(first.changes.map(item => item.change)).toEqual([
      { kind: 'useKey', providerId: 'openai', model: 'gpt-test' },
    ]);
    const sendKey = (body: unknown) => test.api(MODELS_ROUTES.key, { method: 'POST', body: JSON.stringify(body) });
    // Chrome could not give it: not asked again for the same model
    await sendKey({ changeId: first.changes[0].id, problem: 'Chrome has no key saved for this provider.' });
    expect((await push({ mirror: mirror(), ack: [] })).changes).toEqual([]);

    // A model chosen here is never replaced, nor one he chose to forget
    await desktop(DESKTOP_MODELS_ROUTES.use, { providerId: 'ollama', model: 'llama-test' });
    const other = mirror({
      roles: [{ ...mirror().roles[0], using: { providerId: 'openai', model: 'gpt-other' } }],
    });
    expect((await push({ mirror: other, ack: [] })).changes).toEqual([]);
  });

  it('takes a key from the browser only as the answer to his click, and never shows it', async () => {
    test = await startTestBrain();
    await test.pair();
    await push({ mirror: mirror(), ack: [] });
    const sendKey = (body: unknown) => test.api(MODELS_ROUTES.key, { method: 'POST', body: JSON.stringify(body) });

    // A key nobody asked for is refused
    expect((await sendKey({ changeId: 'made-up', key: 'sk-browser' })).status).toBe(404);
    // A local provider needs none, and one with no key saved in Chrome cannot send one
    const ask = (providerId: string) =>
      desktop(DESKTOP_MODELS_ROUTES.use, { providerId, model: 'gpt-test', fromBrowser: true });
    expect((await ask('ollama')).status).toBe(400);

    expect((await ask('openai')).status).toBe(200);
    const waiting = await read();
    expect(waiting.pending.map(item => item.change)).toEqual([
      { kind: 'useKey', providerId: 'openai', model: 'gpt-test' },
    ]);
    const { changes } = await push({ mirror: null, ack: [] });
    expect((await sendKey({ changeId: changes[0].id, key: 'sk-browser' })).status).toBe(200);

    const after = await read();
    expect(after.pending).toEqual([]);
    expect(after.brain).toMatchObject({
      model: { provider: 'openai', baseUrl: 'https://api.openai.com/v1', model: 'gpt-test' },
      keySet: true,
      providerId: 'openai',
    });
    expect(after.keyNote).toMatchObject({ ok: true });
    expect(JSON.stringify(after)).not.toContain('sk-browser');
    // The same answer twice is refused: the change is gone
    expect((await sendKey({ changeId: changes[0].id, key: 'sk-other' })).status).toBe(404);

    // Chrome with no key says why, and Ava's model stays
    await ask('openai');
    const again = await push({ mirror: null, ack: [] });
    await sendKey({ changeId: again.changes[0].id, problem: 'Chrome has no key saved for this provider.' });
    expect((await read()).keyNote).toMatchObject({ ok: false, text: 'Chrome has no key saved for this provider.' });
    expect((await read()).brain.keySet).toBe(true);

    // The window cannot send a key this way
    expect(
      (
        await test.api(MODELS_ROUTES.key, {
          method: 'POST',
          origin: null,
          token: test.brain.desktopToken,
          body: JSON.stringify({ changeId: 'x', key: 'k' }),
        })
      ).status,
    ).not.toBe(200);
  });

  it('shows the browser’s picture, queues his changes for it, and takes the browser’s Smart choice', async () => {
    test = await startTestBrain();
    await test.pair();
    expect((await read()).mirror).toBeNull();

    // No key in Chrome: Ava Brain does not ask for one by itself
    const noKey = mirror({ providers: mirror().providers.map(item => ({ ...item, hasKey: false })) });
    const first = await push({ mirror: noKey, ack: [] });
    expect(first).toMatchObject({ changes: [], brain: { model: null, setAt: null }, tookChoice: false });
    expect((await read()).mirror?.providers.map(item => item.id)).toEqual(['openai', 'ollama']);

    // Only a model that is on and fits the role
    expect(
      (await desktop(DESKTOP_MODELS_ROUTES.role, { role: 'smart', target: { providerId: 'x', model: 'y' } })).status,
    ).toBe(400);
    expect(
      (
        await desktop(DESKTOP_MODELS_ROUTES.role, {
          role: 'smart',
          target: { providerId: 'ollama', model: 'llama-test' },
        })
      ).status,
    ).toBe(200);
    const queued = await push({ mirror: null, ack: [] });
    expect(queued.changes.map(item => item.change)).toEqual([
      { kind: 'role', role: 'smart', target: { providerId: 'ollama', model: 'llama-test' } },
    ]);
    expect((await push({ mirror: null, ack: [queued.changes[0].id] })).changes).toEqual([]);

    // The extension's Smart choice becomes Ava's model here, without a key
    const local = { provider: 'ollama', baseUrl: 'http://localhost:11434/v1', model: 'llama-test' };
    const took = await push({ mirror: null, choice: { model: local, seenSetAt: null } });
    expect(took.tookChoice).toBe(true);
    expect(took.brain.model).toEqual(local);
    expect((await read()).brain).toMatchObject({ ready: true, keySet: false });

    // A choice made over an older model than Ava Brain has now is refused: the later click wins
    const stale = await push({
      mirror: null,
      choice: { model: { ...local, model: 'other' }, seenSetAt: (took.brain.setAt ?? 0) - 1 },
    });
    expect(stale).toMatchObject({ tookChoice: false, brain: { model: local } });

    // An address Ava Brain does not reach (http:// on another machine) is not taken, and the push still answers
    await push({
      mirror: mirror({
        providers: [
          ...mirror().providers,
          { ...mirror().providers[1], id: 'lan', baseUrl: 'http://192.168.1.5:11434' },
        ],
      }),
    });
    const lan = await push({
      mirror: null,
      choice: { model: { ...local, baseUrl: 'http://192.168.1.5:11434/v1' }, seenSetAt: took.brain.setAt },
    });
    expect(lan).toMatchObject({ tookChoice: false, brain: { model: local } });

    // A cloud model with no key kept here would leave Ava unable to answer: not taken
    const cloud = await push({
      mirror: null,
      choice: {
        model: { provider: 'openai', baseUrl: 'https://api.openai.com/v1', model: 'gpt-test' },
        seenSetAt: took.brain.setAt,
      },
    });
    expect(cloud).toMatchObject({ tookChoice: false, brain: { model: local } });

    // An address none of the browser's providers has is never taken
    const elsewhere = await push({
      mirror: null,
      choice: {
        model: { provider: 'custom', baseUrl: 'https://models.example.net/v1', model: 'x' },
        seenSetAt: took.brain.setAt,
      },
    });
    expect(elsewhere).toMatchObject({ tookChoice: false, brain: { model: local } });

    // The extension cannot read the window's routes
    expect((await test.api(DESKTOP_MODELS_ROUTES.read, { method: 'POST' })).status).toBe(403);
  });

  it('uses one of the browser’s models here only with its key, kept in the Keychain and never sent back', async () => {
    test = await startTestBrain();
    await test.pair();
    await push({ mirror: mirror(), ack: [] });

    const noKey = await desktop(DESKTOP_MODELS_ROUTES.use, { providerId: 'openai', model: 'gpt-test' });
    expect(noKey.status).toBe(400);
    expect(await noKey.text()).toContain('needs its key');

    expect((await desktop(DESKTOP_MODELS_ROUTES.use, { providerId: 'gone', model: 'gpt-test' })).status).toBe(404);

    const used = await desktop(DESKTOP_MODELS_ROUTES.use, { providerId: 'openai', model: 'gpt-test', key: 'sk-typed' });
    expect(used.status).toBe(200);
    const after = await read();
    expect(after.brain).toMatchObject({
      ready: true,
      keySet: true,
      model: { provider: 'openai', baseUrl: 'https://api.openai.com/v1', model: 'gpt-test' },
    });
    expect(JSON.stringify(after)).not.toContain('sk-typed');
    // The browser hears of it on its next push, with when it was set
    expect((await push({ mirror: null })).brain.setAt).toBe(after.brain.setAt);

    // Which of the browser's providers he chose it from, for Smart to follow to that one
    expect((await push({ mirror: null })).brain.providerId).toBe('openai');

    // A choice made in the browser never drops the key kept here: Ava's model stays, and the app shows them apart
    const local = { provider: 'ollama', baseUrl: 'http://localhost:11434/v1', model: 'llama-test' };
    const kept = await push({ mirror: null, choice: { model: local, seenSetAt: after.brain.setAt } });
    expect(kept).toMatchObject({ tookChoice: false, brain: { model: { provider: 'openai' } } });
    expect((await read()).brain).toMatchObject({ keySet: true, ready: true });

    // The same address again needs no key
    expect((await desktop(DESKTOP_MODELS_ROUTES.use, { providerId: 'openai', model: 'gpt-test' })).status).toBe(200);
  });

  it('checks Ava’s model at its own address', async () => {
    const asked: string[] = [];
    test = await startTestBrain({
      fetch: (async (url: string) => {
        asked.push(url);
        return new Response(JSON.stringify({ data: [{}] }), { status: 200 });
      }) as never,
    });
    await test.pair();
    await push({ mirror: mirror(), ack: [] });
    await desktop(DESKTOP_MODELS_ROUTES.use, { providerId: 'openai', model: 'gpt-test', key: 'sk-typed' });
    const check = desktopModelsCheckReplySchema.parse(await (await desktop(DESKTOP_MODELS_ROUTES.check)).json());
    expect(check).toMatchObject({ answering: true, models: 1 });
    expect(asked).toEqual(['https://api.openai.com/v1/models']);
  });
});

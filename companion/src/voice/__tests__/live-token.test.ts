import { describe, expect, it, vi } from 'vitest';
import { AUTH_TOKENS_URL, LIVE_CONSTRAINED_ENDPOINT, LiveTokens, usesGemini } from '../live-token';

const GEMINI = { provider: 'gemini', baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai' };
const KEY = 'test-key-not-real';

function tokens(opts: { model?: typeof GEMINI | null; keySet?: boolean; reply?: Response | Error } = {}) {
  const fetch = vi.fn(async () => {
    if (opts.reply instanceof Error) throw opts.reply;
    return opts.reply ?? new Response(JSON.stringify({ name: 'auth_tokens/abc' }), { status: 200 });
  });
  const live = new LiveTokens({
    model: () => ({ model: opts.model === undefined ? GEMINI : opts.model, keySet: opts.keySet ?? true }),
    key: async () => KEY,
    fetch: fetch as unknown as typeof globalThis.fetch,
    now: () => 1_000_000,
  });
  return { live, fetch };
}

describe('Live voice tokens (the Gemini key stays in Ava Brain)', () => {
  it('mints a one-use token locked to the voice model, with the key in a header only', async () => {
    const { live, fetch } = tokens();
    const token = await live.mint('gemini-3.8-live');
    expect(token).toEqual({
      token: 'auth_tokens/abc',
      endpoint: LIVE_CONSTRAINED_ENDPOINT,
      expiresAt: 1_000_000 + 30 * 60_000,
    });
    const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(AUTH_TOKENS_URL);
    expect((init.headers as Record<string, string>)['x-goog-api-key']).toBe(KEY);
    const body = JSON.parse(String(init.body));
    expect(body.uses).toBe(1);
    expect(body.bidiGenerateContentSetup).toEqual({ model: 'models/gemini-3.8-live' });
    expect(String(init.body)).not.toContain(KEY);
    expect(JSON.stringify(token)).not.toContain(KEY);
  });

  it('refuses when his chat model is not Gemini, or has no key, without calling Google', async () => {
    for (const setup of [
      { model: { provider: 'openai', baseUrl: 'https://api.openai.com/v1' } },
      { model: null },
      { keySet: false },
    ]) {
      const { live, fetch } = tokens(setup);
      await expect(live.mint('gemini-3.8-live')).rejects.toMatchObject({ kind: 'not_found' });
      expect(fetch).not.toHaveBeenCalled();
    }
  });

  it("says plainly when Google refuses the key or can't be reached", async () => {
    await expect(tokens({ reply: new Response('', { status: 403 }) }).live.mint('m-1')).rejects.toMatchObject({
      kind: 'auth',
    });
    await expect(tokens({ reply: new Error('offline') }).live.mint('m-1')).rejects.toMatchObject({ kind: 'network' });
    await expect(tokens({ reply: new Response('{}', { status: 200 }) }).live.mint('m-1')).rejects.toMatchObject({
      kind: 'unavailable',
    });
  });

  it('knows a Gemini model by its address, not its label', () => {
    expect(usesGemini(GEMINI)).toBe(true);
    expect(usesGemini({ provider: 'gemini', baseUrl: 'https://example.com/v1' })).toBe(false);
    expect(usesGemini({ provider: 'custom', baseUrl: 'not a url' })).toBe(false);
  });
});

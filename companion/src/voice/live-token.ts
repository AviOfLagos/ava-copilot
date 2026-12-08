import { fail } from '../errors';

/**
 * Gemini Live for the app's voice (V7). The Live socket is opened by the app's main process, which never holds his
 * Gemini key: Ava Brain mints a short-lived, single-use token with it (Google's ephemeral tokens) for each connection.
 * See https://ai.google.dev/gemini-api/docs/ephemeral-tokens.
 */

export const AUTH_TOKENS_URL = 'https://generativelanguage.googleapis.com/v1beta/auth_tokens';
// Tokens only open sessions on the constrained endpoint, with access_token in place of the key
export const LIVE_CONSTRAINED_ENDPOINT =
  'wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContentConstrained';
// A conversation may run 30 minutes on one token; it must start within a minute of minting
const SESSION_MS = 30 * 60_000;
const START_WITHIN_MS = 60_000;
const GEMINI_HOST = 'generativelanguage.googleapis.com';

export interface LiveToken {
  token: string;
  endpoint: string;
  expiresAt: number;
}

export interface LiveTokenDeps {
  // His chat model and whether its key is kept (the Assistant's `model()`)
  model: () => { model: { provider: string; baseUrl: string } | null; keySet: boolean };
  // The kept key, read from the Keychain only here
  key: () => Promise<string | null>;
  fetch?: typeof fetch;
  now?: () => number;
}

/** Whether his chat model is Gemini, so its key also opens Gemini Live. */
export function usesGemini(model: { provider: string; baseUrl: string } | null): boolean {
  if (!model) return false;
  try {
    return new URL(model.baseUrl).hostname === GEMINI_HOST;
  } catch {
    return false;
  }
}

export class LiveTokens {
  constructor(private readonly deps: LiveTokenDeps) {}

  /** A one-use token for one Live connection with `model`; refused when his model is not Gemini or has no key. */
  async mint(model: string): Promise<LiveToken> {
    const set = this.deps.model();
    if (!usesGemini(set.model) || !set.keySet) {
      fail('not_found', 'Live voice uses your Gemini key: choose Google Gemini in Settings › Models.');
    }
    const key = await this.deps.key();
    if (!key) fail('not_found', 'Live voice uses your Gemini key: add it again in Settings › Models.');
    const now = this.deps.now?.() ?? Date.now();
    const expiresAt = now + SESSION_MS;
    let response: Response;
    try {
      response = await (this.deps.fetch ?? fetch)(AUTH_TOKENS_URL, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-goog-api-key': key },
        body: JSON.stringify({
          uses: 1,
          expireTime: new Date(expiresAt).toISOString(),
          newSessionExpireTime: new Date(now + START_WITHIN_MS).toISOString(),
          // Locked to the voice model: the token cannot be used for anything else
          bidiGenerateContentSetup: { model: `models/${model}` },
        }),
        signal: AbortSignal.timeout(10_000),
      });
    } catch {
      fail('network', 'Google could not be reached for a voice session.');
    }
    if (response.status === 401 || response.status === 403) fail('auth', 'Google refused your Gemini key.');
    if (response.status === 429) fail('rate_limit', 'Google says the Gemini key is over its limit for now.');
    if (!response.ok) fail('unavailable', 'Google did not open a voice session.');
    const body = (await response.json().catch(() => null)) as { name?: unknown } | null;
    if (typeof body?.name !== 'string' || !body.name.startsWith('auth_tokens/')) {
      fail('unavailable', 'Google did not give a voice session token.');
    }
    return { token: body.name, endpoint: LIVE_CONSTRAINED_ENDPOINT, expiresAt };
  }
}

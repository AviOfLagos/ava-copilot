import { AppError } from '../errors';
import type { FailureKind } from '@protocol';

/**
 * What kind of failure a model call or a run met, from the HTTP status, the provider's own error code and the fetch
 * error's type (#175). Plain code decides; nothing here calls a model. The provider's words are read only to find a
 * known code and are never shown or kept: they may echo a key or an account.
 */

export interface Failure {
  kind: FailureKind;
  // Passes by itself: trying again later may work with nothing changed
  temporary: boolean;
  status?: number;
  // The provider's error code, when it gave a known one
  code?: string;
}

const TEMPORARY: ReadonlySet<FailureKind> = new Set(['rate-limit', 'busy', 'unreachable', 'timeout']);

// Messages Ava Brain itself throws when no model or no key is set (assistant/loop.ts)
export const NO_MODEL = 'Ava has no model to answer with yet. Choose one and paste its key in Settings › Model.';
export const NO_KEY = 'The model’s key is not in the Keychain any more. Paste it again in Settings › Model.';

type CallError = {
  name?: string;
  statusCode?: number;
  message?: string;
  isRetryable?: boolean;
  responseBody?: string;
  data?: unknown;
  lastError?: unknown;
  cause?: unknown;
};

/** The AI SDK wraps the last failure of its own retries; the inner one carries the status. */
export const innerCallError = (error: unknown): CallError => {
  const err = (error ?? {}) as CallError;
  return (err.name === 'AI_RetryError' && err.lastError ? err.lastError : err) as CallError;
};

// The longest stretch of a provider's reply read for a code
const BODY_READ_MAX = 4000;

// Codes (or fixed phrases) that mean the account has no credit or hit a hard limit: waiting does not help
const QUOTA =
  /insufficient_quota|billing_hard_limit_reached|billing_not_active|credit balance is too low|payment_required|quota_exhausted_permanently/i;
// The request is more than the model takes
const TOO_LONG =
  /context_length_exceeded|string_above_max_length|request_too_large|prompt is too long|maximum context length|exceeds the context window|too many tokens/i;
// The provider says it is overloaded (Anthropic's 529 and its error type)
const OVERLOADED = /overloaded_error|overloaded|server_busy|UNAVAILABLE/;
// Codes and errors that mean the network, not the provider: another try may reach it
const NETWORK =
  /fetch failed|ECONNRESET|ETIMEDOUT|EAI_AGAIN|EPIPE|ENETUNREACH|EHOSTUNREACH|UND_ERR_SOCKET|socket hang up|network/i;
// A wrong address, or a local model that is off: another try will not fix it, his model setting will
const ADDRESS = /ENOTFOUND|ECONNREFUSED|Invalid URL|ERR_INVALID_URL/i;

/** The provider's error code from its parsed reply, in the shapes OpenAI, Anthropic and Gemini use. */
function providerCode(data: unknown): string | undefined {
  const first = Array.isArray(data) ? data[0] : data;
  const error = (first as { error?: unknown } | undefined)?.error;
  if (!error || typeof error !== 'object') return undefined;
  const fields = error as { code?: unknown; type?: unknown; status?: unknown };
  for (const value of [fields.code, fields.type, fields.status]) {
    if (typeof value === 'string' && /^[A-Za-z_]{2,60}$/.test(value)) return value;
  }
  return undefined;
}

const causeCode = (cause: unknown): string => {
  const code = (cause as { code?: unknown } | undefined)?.code;
  return typeof code === 'string' ? code : '';
};

const make = (kind: FailureKind, extra: { status?: number; code?: string } = {}): Failure => ({
  kind,
  temporary: TEMPORARY.has(kind),
  ...(extra.status !== undefined ? { status: extra.status } : {}),
  ...(extra.code ? { code: extra.code } : {}),
});

/** Ava Brain's own errors, which already carry a kind. */
function fromAppError(error: AppError): Failure {
  if (error.message === NO_MODEL || error.message === NO_KEY) return make('no-model');
  switch (error.kind) {
    case 'rate_limit':
      return make('rate-limit');
    case 'unavailable':
      return make('busy');
    case 'network':
      return make('unreachable');
    case 'timeout':
      return make('timeout');
    case 'quota':
    case 'budget':
      return make('quota');
    case 'auth':
    case 'forbidden':
      return make('key');
    case 'not_found':
      return make('not-found');
    case 'invalid':
      return make('refused');
    case 'cancelled':
      return make('stopped');
    default:
      return make('unknown');
  }
}

/** What kind of failure `error` is, and whether it passes by itself. */
export function classifyFailure(error: unknown): Failure {
  if (AppError.isInstance(error)) return fromAppError(error as AppError);
  const err = innerCallError(error);
  if (err.name === 'AbortError') return make('stopped');
  if (err.name === 'TimeoutError') return make('timeout');
  const status = typeof err.statusCode === 'number' ? err.statusCode : undefined;
  const code = providerCode(err.data);
  const body = typeof err.responseBody === 'string' ? err.responseBody.slice(0, BODY_READ_MAX) : '';
  const said = `${code ?? ''} ${body}`;
  if (status !== undefined) {
    // A provider that is down or overloaded is busy, whatever else its reply says
    if (status >= 500 || status === 408 || status === 409 || OVERLOADED.test(code ?? ''))
      return make('busy', { status, code });
    // A 429 is a rate limit (tokens per minute included) unless the account itself is out of credit
    if (status === 429) return make(QUOTA.test(code ?? '') ? 'quota' : 'rate-limit', { status, code });
    if (status === 402 || QUOTA.test(said)) return make('quota', { status, code });
    if (status === 413 || TOO_LONG.test(said)) return make('too-long', { status, code });
    if (status === 401 || status === 403) return make('key', { status, code });
    if (status === 404) return make('not-found', { status, code });
    if (status >= 400) return make('refused', { status, code });
    return make('unknown', { status, code });
  }
  const cause = causeCode(err.cause);
  const words = `${err.message ?? ''} ${cause}`;
  // Network words count only on a fetch or call error, or one carrying a system error code: not on any bug's message
  const fetchLike = err.name === 'TypeError' || err.name === 'AI_APICallError' || Boolean(cause);
  if (fetchLike && ADDRESS.test(words)) return make('address');
  if (fetchLike && NETWORK.test(words)) return make('unreachable');
  // The SDK's call error with no status: the request never got an answer, unless the SDK says another try is useless
  if (err.name === 'AI_APICallError') return make(err.isRetryable === false ? 'unknown' : 'unreachable');
  // The SDK's own word that the provider said "try again" with no status we know
  if (err.isRetryable === true) return make('busy');
  return make('unknown');
}

// How providers say a model cannot take tools: Ollama ("… does not support tools"), OpenAI-compatible servers
// ("tool calling is not supported", "tools are not supported"), LM Studio and llama.cpp
const NO_TOOLS =
  /does not support tools|(?:tool|function)[ _-]?(?:calling|use|call)s? (?:is |are )?not supported|tools? (?:is |are )?not supported|no tool support|does not support (?:tool|function)/i;

/**
 * Whether the provider refused the turn only because the model cannot take tools (gemma3 and other small local
 * models). The turn is then asked again without tools: a plain "hi" must still be answered.
 */
export function noToolSupport(error: unknown): boolean {
  const err = innerCallError(error);
  const status = typeof err.statusCode === 'number' ? err.statusCode : undefined;
  if (status !== undefined && (status < 400 || status >= 500)) return false;
  const body = typeof err.responseBody === 'string' ? err.responseBody.slice(0, BODY_READ_MAX) : '';
  return NO_TOOLS.test(`${err.message ?? ''} ${body}`);
}

import { describe, expect, it } from 'vitest';
import { classifyFailure, NO_KEY } from '../assistant/failure';
import { plainTurnError, turnErrorFix } from '../assistant/loop';
import { retryPlan } from '../assistant/retry';
import { AppError } from '../errors';
import type { FailureKind } from '@protocol';

/**
 * Eval (#175): provider failures in the shapes the AI SDK hands Ava Brain, as OpenAI, Anthropic, Gemini, OpenRouter
 * and a local Ollama send them, replayed through the classifier. Bodies are made up in the providers' formats.
 */
const call = (statusCode: number, data: unknown, headers: Record<string, string> = {}) => ({
  name: 'AI_APICallError',
  statusCode,
  data,
  responseBody: JSON.stringify(data),
  responseHeaders: headers,
  message: 'provider said no',
});

const CASES: { name: string; error: unknown; kind: FailureKind; temporary: boolean; retried: boolean }[] = [
  {
    name: 'OpenAI: out of credit (429 insufficient_quota)',
    error: call(429, {
      error: { message: 'You exceeded your current quota', type: 'insufficient_quota', code: 'insufficient_quota' },
    }),
    kind: 'quota',
    temporary: false,
    retried: false,
  },
  {
    name: 'OpenAI: requests per minute (429 rate_limit_exceeded)',
    error: call(
      429,
      { error: { message: 'Rate limit reached', type: 'requests', code: 'rate_limit_exceeded' } },
      { 'retry-after': '2' },
    ),
    kind: 'rate-limit',
    temporary: true,
    retried: true,
  },
  {
    name: 'Anthropic: overloaded (529)',
    error: call(529, { type: 'error', error: { type: 'overloaded_error', message: 'Overloaded' } }),
    kind: 'busy',
    temporary: true,
    retried: true,
  },
  {
    name: 'Anthropic: credit balance too low (400)',
    error: call(400, {
      type: 'error',
      error: { type: 'invalid_request_error', message: 'Your credit balance is too low to access the API.' },
    }),
    kind: 'quota',
    temporary: false,
    retried: false,
  },
  {
    name: 'Gemini: per-minute limit (429 RESOURCE_EXHAUSTED)',
    error: call(429, [{ error: { code: 429, message: 'Resource has been exhausted', status: 'RESOURCE_EXHAUSTED' } }]),
    kind: 'rate-limit',
    temporary: true,
    retried: true,
  },
  {
    name: 'Gemini: unavailable (503 UNAVAILABLE)',
    error: call(503, [{ error: { code: 503, message: 'The model is overloaded.', status: 'UNAVAILABLE' } }]),
    kind: 'busy',
    temporary: true,
    retried: true,
  },
  {
    name: 'OpenRouter: payment required (402)',
    error: call(402, { error: { code: 402, message: 'Insufficient credits' } }),
    kind: 'quota',
    temporary: false,
    retried: false,
  },
  {
    name: 'OpenAI: chat too long (400 context_length_exceeded)',
    error: call(400, {
      error: { message: 'maximum context length is 128000 tokens', code: 'context_length_exceeded' },
    }),
    kind: 'too-long',
    temporary: false,
    retried: false,
  },
  {
    name: 'Anthropic: prompt too long (400)',
    error: call(400, {
      type: 'error',
      error: { type: 'invalid_request_error', message: 'prompt is too long: 210000 tokens > 200000 maximum' },
    }),
    kind: 'too-long',
    temporary: false,
    retried: false,
  },
  {
    name: 'A model that takes no tools (400)',
    error: call(400, { error: { message: 'tools are not supported', code: 'invalid_request' } }),
    kind: 'refused',
    temporary: false,
    retried: false,
  },
  {
    name: 'Wrong key (401)',
    error: call(401, { error: { code: 'invalid_api_key' } }),
    kind: 'key',
    temporary: false,
    retried: false,
  },
  {
    name: 'Unknown model (404)',
    error: call(404, { error: { code: 'model_not_found' } }),
    kind: 'not-found',
    temporary: false,
    retried: false,
  },
  {
    name: 'Ollama is off (ECONNREFUSED)',
    error: Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } }),
    kind: 'address',
    temporary: false,
    retried: false,
  },
  {
    name: 'Wi-Fi dropped (ECONNRESET)',
    error: Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNRESET' } }),
    kind: 'unreachable',
    temporary: true,
    retried: true,
  },
  {
    name: 'A typo in the address (ENOTFOUND)',
    error: Object.assign(new TypeError('fetch failed'), { cause: { code: 'ENOTFOUND' } }),
    kind: 'address',
    temporary: false,
    retried: false,
  },
  {
    name: 'The turn ran out of time',
    error: { name: 'TimeoutError' },
    kind: 'timeout',
    temporary: true,
    retried: false,
  },
  { name: 'His Stop', error: { name: 'AbortError' }, kind: 'stopped', temporary: false, retried: false },
  {
    name: 'A bug in Ava’s own code',
    error: new Error('x is not a function'),
    kind: 'unknown',
    temporary: false,
    retried: false,
  },
  {
    name: 'Inside the SDK’s retry wrapper',
    error: { name: 'AI_RetryError', lastError: call(502, null) },
    kind: 'busy',
    temporary: true,
    retried: true,
  },
];

CASES.push(
  {
    name: 'Groq/OpenAI: tokens per minute (429 request_too_large)',
    error: call(429, {
      error: { message: 'Request too large: tokens per minute', code: 'rate_limit_exceeded', type: 'tokens' },
    }),
    kind: 'rate-limit',
    temporary: true,
    retried: true,
  },
  {
    name: 'A 503 whose words mention tokens stays busy',
    error: call(503, { error: { message: 'too many tokens in flight, payment_required later' } }),
    kind: 'busy',
    temporary: true,
    retried: true,
  },
  {
    name: 'A bug whose message says "network" is not a lost connection',
    error: new Error('network settings object is undefined'),
    kind: 'unknown',
    temporary: false,
    retried: false,
  },
  {
    name: 'A call error the SDK says is not worth another try',
    error: { name: 'AI_APICallError', isRetryable: false, message: 'Invalid JSON response' },
    kind: 'unknown',
    temporary: false,
    retried: false,
  },
);

describe('failure classes (#175)', () => {
  for (const item of CASES) {
    it(item.name, () => {
      const failure = classifyFailure(item.error);
      expect(failure.kind).toBe(item.kind);
      expect(failure.temporary).toBe(item.temporary);
      expect(retryPlan(item.error, 1, 0) !== null).toBe(item.retried);
    });
  }

  it('keeps the provider’s known code and the status, never its words', () => {
    const failure = classifyFailure(CASES[0].error);
    expect(failure).toEqual({ kind: 'quota', temporary: false, status: 429, code: 'insufficient_quota' });
    expect(JSON.stringify(classifyFailure(call(400, { error: { code: 'sk-live key=abc 123' } })))).not.toContain('sk-');
  });

  it('classes Ava Brain’s own errors by their kind', () => {
    expect(classifyFailure(new AppError('invalid', NO_KEY)).kind).toBe('no-model');
    expect(classifyFailure(new AppError('timeout', 'Stopped.')).kind).toBe('timeout');
    expect(classifyFailure(new AppError('rate_limit', 'Slow down.')).temporary).toBe(true);
  });

  it('says each class plainly and shows the model setting only where it fixes it', () => {
    expect(plainTurnError(CASES[0].error)).toMatch(/out of credit/);
    expect(plainTurnError(CASES[7].error)).toMatch(/too long for the model/);
    expect(plainTurnError(CASES[1].error)).toMatch(/limiting requests/);
    expect(turnErrorFix(CASES[0].error)).toBeUndefined();
    expect(turnErrorFix(CASES[7].error)).toBeUndefined();
    expect(turnErrorFix(call(401, null))).toBe('model');
    expect(turnErrorFix(new AppError('invalid', NO_KEY))).toBe('model');
    // Ava Brain's own "not found" (a chat, a file) is not his model setting
    expect(turnErrorFix(new AppError('not_found', 'That chat is gone.'))).toBeUndefined();
  });
});

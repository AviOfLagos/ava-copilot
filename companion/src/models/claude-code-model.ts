import type { LanguageModel } from 'ai';
import type { ClaudeCodeModelName } from '@protocol';
import { AppError } from '../errors';
import { CLAUDE_CODE_PROVIDER, ClaudeCodeError } from './claude-code';
import type { ClaudeCodeCli, ClaudeCodeUsage } from './claude-code';

/**
 * His Claude Code plan as an AI SDK model (docs/claude-code-model.md), so Ava's loop uses it like any other: one call
 * is one `claude -p` run with its tools off. It is never given Ava's tools: the loop treats it as a model that takes
 * none, and a call that brings tools anyway is refused rather than run without them silently.
 *
 * When the plan is at its usage limit, the call is answered by his other model (Settings' model) when he has one,
 * with a line saying so, and Ava Brain is told the limit so its next turns go there directly until it resets.
 */

type ModelV4 = Extract<Exclude<LanguageModel, string>, { specificationVersion: 'v4' }>;
type CallOptions = Parameters<ModelV4['doGenerate']>[0];
type GenerateResult = Awaited<ReturnType<ModelV4['doGenerate']>>;
type StreamResult = Awaited<ReturnType<ModelV4['doStream']>>;
type StreamPart = StreamResult['stream'] extends ReadableStream<infer P> ? P : never;
type Prompt = CallOptions['prompt'];

// A limit with no reset time from the CLI: the other model answers for this long before the plan is tried again
export const LIMIT_PAUSE_MS = 30 * 60_000;

export interface ClaudeCodeModelOptions {
  cli: Pick<ClaudeCodeCli, 'run'>;
  model: ClaudeCodeModelName;
  // Told when the plan is at its limit (until when, ms)
  onLimit?: (until: number) => void;
  // His other model, to answer in its place while the plan is at its limit; null when he has none
  fallback?: () => Promise<{ model: LanguageModel; name: string } | null>;
  now?: () => number;
}

/** The chat as one prompt for the CLI: the system words apart, the rest as a marked transcript. */
export function promptText(prompt: Prompt): { system: string; prompt: string } {
  const system: string[] = [];
  const turns: { role: 'user' | 'assistant'; text: string }[] = [];
  for (const message of prompt) {
    if (message.role === 'system') {
      system.push(message.content);
      continue;
    }
    if (message.role === 'tool') continue;
    const words: string[] = [];
    for (const part of message.content) {
      if (part.type === 'text') words.push(part.text);
      else if (part.type === 'file')
        words.push(`(An attachment${part.filename ? ` "${part.filename}"` : ''} this model cannot see.)`);
    }
    const text = words.join('\n').trim();
    if (text) turns.push({ role: message.role, text });
  }
  const last = turns.at(-1);
  if (turns.length === 1 && last?.role === 'user') return { system: system.join('\n'), prompt: last.text };
  const lines = turns.map(turn => `<message role="${turn.role}">\n${turn.text}\n</message>`);
  return {
    system: system.join('\n'),
    prompt: [
      'The conversation so far, oldest first. Answer the last user message as the assistant, in your own words, without these tags.',
      ...lines,
    ].join('\n'),
  };
}

const usageOf = (usage: ClaudeCodeUsage | null): GenerateResult['usage'] => ({
  inputTokens: { total: usage?.inputTokens, noCache: undefined, cacheRead: undefined, cacheWrite: undefined },
  outputTokens: { total: usage?.outputTokens, text: usage?.outputTokens, reasoning: undefined },
});

/** A CLI failure as Ava Brain's own error, in her words. */
export function asAppError(error: unknown): unknown {
  if (!(error instanceof ClaudeCodeError)) return error;
  switch (error.kind) {
    case 'limit':
      return new AppError('quota', error.message);
    case 'signed-out':
      return new AppError('auth', error.message);
    case 'missing':
      return new AppError('unavailable', 'Claude Code is not installed on this Mac any more. See Settings › Models.');
    case 'stopped':
      return Object.assign(new Error('Stopped.'), { name: 'AbortError' });
    case 'tools-on':
      return new AppError('forbidden', error.message);
    default:
      return new AppError('unknown', error.message);
  }
}

export function limitNote(name: string, until: number | null): string {
  const when = until
    ? ` It resets around ${new Date(until).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}.`
    : '';
  return `(Your Claude Code plan reached its usage limit, so ${name} answered this.${when})\n\n`;
}

export function claudeCodeModel(options: ClaudeCodeModelOptions): ModelV4 {
  const now = options.now ?? Date.now;
  const refuseTools = (call: CallOptions) => {
    if (call.tools?.length)
      throw new AppError('invalid', 'Your Claude Code plan answers in words only here; it is never given tools.');
  };

  /** At the limit: told to Ava Brain, then answered by his other model if he has one. */
  const atLimit = async (error: ClaudeCodeError) => {
    // A reset time the CLI gave is kept to within a week (its longest window); none or a past one waits 30 minutes
    const until =
      error.resetsAt && error.resetsAt > now()
        ? Math.min(error.resetsAt, now() + 7 * 24 * 60 * 60_000)
        : now() + LIMIT_PAUSE_MS;
    options.onLimit?.(until);
    const other = (await options.fallback?.()) ?? null;
    if (!other)
      throw new AppError(
        'quota',
        `${error.message} Set another model in Settings › Models to keep going until it resets.`,
      );
    return { other, note: limitNote(other.name, error.resetsAt) };
  };

  const model: ModelV4 = {
    specificationVersion: 'v4',
    provider: CLAUDE_CODE_PROVIDER,
    modelId: options.model,
    supportedUrls: {},

    async doGenerate(call) {
      refuseTools(call);
      const { system, prompt } = promptText(call.prompt);
      let text = '';
      let usage: ClaudeCodeUsage | null = null;
      try {
        for await (const event of options.cli.run({ model: options.model, system, prompt, signal: call.abortSignal })) {
          if (event.type === 'text') text += event.text;
          else usage = event.usage;
        }
      } catch (error) {
        if (error instanceof ClaudeCodeError && error.kind === 'limit' && !text) {
          const { other, note } = await atLimit(error);
          const answer = await (other.model as ModelV4).doGenerate(call);
          return { ...answer, content: [{ type: 'text', text: note }, ...answer.content] };
        }
        throw asAppError(error);
      }
      return {
        content: [{ type: 'text', text }],
        finishReason: { unified: 'stop', raw: 'end_turn' },
        usage: usageOf(usage),
        warnings: [],
      };
    },

    async doStream(call) {
      refuseTools(call);
      const { system, prompt } = promptText(call.prompt);
      // His Stop (the call's signal) or the stream being cancelled ends the CLI at once
      const own = new AbortController();
      const signal = call.abortSignal ? AbortSignal.any([call.abortSignal, own.signal]) : own.signal;
      const events = options.cli.run({ model: options.model, system, prompt, signal });
      // The first event is read before the stream is handed back, so a limit or a sign-out fails the call itself
      // (and the limit can go to the other model) instead of an empty answer
      let first: IteratorResult<Awaited<ReturnType<typeof events.next>>['value']>;
      try {
        first = await events.next();
      } catch (error) {
        if (error instanceof ClaudeCodeError && error.kind === 'limit') {
          const { other, note } = await atLimit(error);
          const answer = await (other.model as ModelV4).doStream(call);
          const id = 'limit-note';
          const lead: StreamPart[] = [
            { type: 'text-start', id },
            { type: 'text-delta', id, delta: note },
            { type: 'text-end', id },
          ];
          const reader = answer.stream.getReader();
          let started = false;
          return {
            ...answer,
            stream: new ReadableStream<StreamPart>({
              async pull(controller) {
                const { done, value } = await reader.read();
                if (done) return controller.close();
                controller.enqueue(value);
                // The note goes right after the stream's start, before any words
                if (!started && value.type === 'stream-start') {
                  started = true;
                  for (const part of lead) controller.enqueue(part);
                }
              },
              cancel: reason => reader.cancel(reason),
            }),
          };
        }
        throw asAppError(error);
      }
      const id = 'text';
      return {
        stream: new ReadableStream<StreamPart>({
          async start(controller) {
            // Nothing more goes on a stream that was cancelled
            const put = (part: StreamPart) => {
              if (own.signal.aborted) return;
              try {
                controller.enqueue(part);
              } catch {
                // closed meanwhile
              }
            };
            put({ type: 'stream-start', warnings: [] });
            put({ type: 'text-start', id });
            let usage: ClaudeCodeUsage | null = null;
            try {
              let next = first;
              while (!next.done) {
                const event = next.value;
                if (event.type === 'text') put({ type: 'text-delta', id, delta: event.text });
                else usage = event.usage;
                next = await events.next();
              }
              put({ type: 'text-end', id });
              put({ type: 'finish', finishReason: { unified: 'stop', raw: 'end_turn' }, usage: usageOf(usage) });
            } catch (error) {
              put({ type: 'error', error: asAppError(error) });
            }
            if (!own.signal.aborted) {
              try {
                controller.close();
              } catch {
                // closed meanwhile
              }
            }
          },
          cancel() {
            own.abort();
          },
        }),
      };
    },
  };
  return model;
}

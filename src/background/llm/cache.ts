import type { SystemModelMessage } from 'ai';
import { ProviderTypeEnum } from '@extension/storage';
import type { ChatModel } from './types';

/**
 * Prompt caching for the start of every request (issue #133). A request is tools, then the rules (the system
 * message), then the conversation; the first two are the same from one step to the next, so they are marked as
 * a prefix the provider may keep. A marker on the system message covers the tools before it too.
 *
 * - Anthropic needs the marker (`cacheControl`); a read costs a tenth of an input token.
 * - OpenRouter passes the same marker on to Anthropic models; its other models cache on their own.
 * - OpenAI, DeepSeek and Gemini cache a repeated prefix on their own, so nothing is sent for them. That is why the
 *   tools and rules must stay byte for byte identical between steps (`prompt-budget` tests this).
 */
export type Instructions = string | SystemModelMessage;

const EPHEMERAL = { type: 'ephemeral' } as const;

/** The provider options that mark a system message as a cacheable prefix, or undefined where none are needed. */
export function cacheMarker(
  chatModel: Pick<ChatModel, 'provider' | 'modelName'>,
): SystemModelMessage['providerOptions'] {
  if (chatModel.provider === ProviderTypeEnum.Anthropic) return { anthropic: { cacheControl: EPHEMERAL } };
  if (chatModel.provider === ProviderTypeEnum.OpenRouter && /^anthropic\//.test(chatModel.modelName)) {
    return { openrouter: { cacheControl: EPHEMERAL } };
  }
  return undefined;
}

/** The instructions as the system message to send: marked when the provider needs a marker. */
export function cacheableInstructions(
  chatModel: Pick<ChatModel, 'provider' | 'modelName'>,
  text: string | undefined,
): Instructions | undefined {
  if (!text) return undefined;
  const providerOptions = cacheMarker(chatModel);
  return providerOptions ? { role: 'system', content: text, providerOptions } : text;
}

/** Adds text after instructions, keeping their marker. */
export function appendInstructions(instructions: Instructions | undefined, extra: string): Instructions {
  if (!instructions) return extra;
  if (typeof instructions === 'string') return `${instructions}\n\n${extra}`;
  return { ...instructions, content: `${instructions.content}\n\n${extra}` };
}

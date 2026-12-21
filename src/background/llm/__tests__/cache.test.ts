import { describe, expect, it } from 'vitest';
import { ProviderTypeEnum } from '@extension/storage';
import { appendInstructions, cacheableInstructions } from '../cache';

describe('prompt cache markers', () => {
  it('marks the system message for Anthropic', () => {
    expect(cacheableInstructions({ provider: ProviderTypeEnum.Anthropic, modelName: 'claude-x' }, 'rules')).toEqual({
      role: 'system',
      content: 'rules',
      providerOptions: { anthropic: { cacheControl: { type: 'ephemeral' } } },
    });
  });

  it('marks Anthropic models on OpenRouter only', () => {
    const marked = cacheableInstructions(
      { provider: ProviderTypeEnum.OpenRouter, modelName: 'anthropic/claude-x' },
      'r',
    );
    expect(marked).toMatchObject({ providerOptions: { openrouter: { cacheControl: { type: 'ephemeral' } } } });
    expect(cacheableInstructions({ provider: ProviderTypeEnum.OpenRouter, modelName: 'openai/gpt-x' }, 'r')).toBe('r');
  });

  it('sends plain text where the provider caches by itself', () => {
    for (const provider of [ProviderTypeEnum.OpenAI, ProviderTypeEnum.Gemini, ProviderTypeEnum.DeepSeek]) {
      expect(cacheableInstructions({ provider, modelName: 'm' }, 'rules')).toBe('rules');
    }
    expect(cacheableInstructions({ provider: ProviderTypeEnum.Anthropic, modelName: 'm' }, undefined)).toBeUndefined();
  });

  it('keeps the marker when text is added after the rules', () => {
    const marked = cacheableInstructions({ provider: ProviderTypeEnum.Anthropic, modelName: 'm' }, 'rules')!;
    expect(appendInstructions(marked, 'more')).toMatchObject({
      content: 'rules\n\nmore',
      providerOptions: expect.anything(),
    });
    expect(appendInstructions('rules', 'more')).toBe('rules\n\nmore');
    expect(appendInstructions(undefined, 'more')).toBe('more');
  });
});

import { describe, expect, it } from 'vitest';
import type { UsageEvent } from '@extension/storage';
import { cacheShares } from '../cacheShare';

const event = (providerId: string, inputTokens: number, cachedInputTokens?: number) =>
  ({ providerId, inputTokens, cachedInputTokens }) as UsageEvent;

describe('cacheShares', () => {
  it('adds up the cached share per provider', () => {
    const shares = cacheShares([event('anthropic', 1000, 900), event('anthropic', 1000, 700), event('openai', 500, 0)]);
    expect(shares).toEqual([
      { providerId: 'anthropic', inputTokens: 2000, cachedTokens: 1600, share: 0.8 },
      { providerId: 'openai', inputTokens: 500, cachedTokens: 0, share: 0 },
    ]);
  });

  it('leaves out a provider that never reports it', () => {
    expect(cacheShares([event('gemini', 1000), event('gemini', 400)])).toEqual([]);
  });
});

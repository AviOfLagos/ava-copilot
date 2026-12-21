import type { UsageEvent } from '@extension/storage';

export interface CacheShare {
  providerId: string;
  inputTokens: number;
  cachedTokens: number;
  /** Cached share of the input, 0 to 1 */
  share: number;
}

/**
 * How much of each provider's input came from its prompt cache (#133). A provider that never says (no event has
 * `cachedInputTokens`) is left out, not shown as 0: "no reading" is not "no hits".
 */
export function cacheShares(events: UsageEvent[]): CacheShare[] {
  const byProvider = new Map<string, { input: number; cached: number }>();
  for (const event of events) {
    if (event.cachedInputTokens === undefined) continue;
    const row = byProvider.get(event.providerId) ?? { input: 0, cached: 0 };
    row.input += event.inputTokens;
    row.cached += event.cachedInputTokens;
    byProvider.set(event.providerId, row);
  }
  return [...byProvider.entries()]
    .filter(([, row]) => row.input > 0)
    .map(([providerId, row]) => ({
      providerId,
      inputTokens: row.input,
      cachedTokens: row.cached,
      share: row.cached / row.input,
    }));
}

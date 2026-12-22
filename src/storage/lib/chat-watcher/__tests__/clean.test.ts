import { describe, expect, it } from 'vitest';
import { cleanChatWatcherConfig } from '..';

describe('cleanChatWatcherConfig', () => {
  it('defaults to nothing watched, draft, kill switch off', () => {
    const c = cleanChatWatcherConfig(undefined);
    expect(c.chats).toEqual([]);
    expect(c.off).toBe(false);
  });
  it('mode is draft unless exactly "auto"', () => {
    const c = cleanChatWatcherConfig({
      chats: [
        { platform: 'slack', chatId: 'C1', mode: 'AUTO' as never, knowledge: '' },
        { platform: 'slack', chatId: 'C2', mode: 'auto', knowledge: '' },
      ],
    });
    expect(c.chats.map(x => x.mode)).toEqual(['draft', 'auto']);
  });
  it('drops bad chats and clamps the rate limit', () => {
    const c = cleanChatWatcherConfig({
      chats: [{ platform: 'telegram' as never, chatId: 'x', mode: 'draft', knowledge: '' }],
      rate: { max: 9999, windowMs: 1 },
      maxReplyChars: 999999,
    });
    expect(c.chats).toEqual([]);
    expect(c.rate).toEqual({ max: 20, windowMs: 60_000 });
    expect(c.maxReplyChars).toBe(1000);
  });
});

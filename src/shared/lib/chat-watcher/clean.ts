import { DEFAULT_CHAT_WATCHER_CONFIG } from './types';
import type { AllowedChat, ChatWatcherConfig } from './types';

const text = (value: unknown, max: number) => (typeof value === 'string' ? value.trim().slice(0, max) : '');
const list = (value: unknown, max = 50) =>
  Array.isArray(value)
    ? value
        .map(item => text(item, 80))
        .filter(Boolean)
        .slice(0, max)
    : [];

/** Whatever is stored, a read is well formed and never loosens a safety default (mode is 'draft' unless exactly 'auto'). */
export function cleanChatWatcherConfig(input: Partial<ChatWatcherConfig> | null | undefined): ChatWatcherConfig {
  const d = DEFAULT_CHAT_WATCHER_CONFIG;
  const i = input ?? {};
  const chats: AllowedChat[] = (Array.isArray(i.chats) ? i.chats : [])
    .filter(
      chat => chat && text(chat.chatId, 200) && ['whatsapp-web', 'slack', 'whatsapp-cloud'].includes(chat.platform),
    )
    .slice(0, 50)
    .map(chat => ({
      platform: chat.platform,
      chatId: text(chat.chatId, 200),
      mode: chat.mode === 'auto' ? 'auto' : 'draft',
      knowledge: text(chat.knowledge, 6000),
    }));
  const rate = i.rate ?? d.rate;
  const num = (value: unknown, fallback: number, min: number, max: number) =>
    typeof value === 'number' && Number.isFinite(value) ? Math.min(max, Math.max(min, Math.round(value))) : fallback;
  return {
    off: i.off === true,
    chats,
    names: list(i.names).length ? list(i.names) : d.names,
    ownSenders: list(i.ownSenders),
    productTerms: list(i.productTerms),
    rate: { max: num(rate.max, d.rate.max, 1, 20), windowMs: num(rate.windowMs, d.rate.windowMs, 60_000, 86_400_000) },
    maxReplyChars: num(i.maxReplyChars, d.maxReplyChars, 80, 1000),
  };
}

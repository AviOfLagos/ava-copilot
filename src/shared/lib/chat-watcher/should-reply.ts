import type { AllowedChat, ChatEvent, ChatWatcherConfig, Decision } from './types';

/** The allowlist entry for a chat, or null. Exact match on platform and id (names are matched case-insensitively). */
export function findChat(config: ChatWatcherConfig, platform: string, chatId: string): AllowedChat | null {
  const id = chatId.trim().toLowerCase();
  return config.chats.find(chat => chat.platform === platform && chat.chatId.trim().toLowerCase() === id) ?? null;
}

/**
 * Whether Ava may even look at a chat. The watcher calls this BEFORE reading any message text, so a chat that is
 * not on the list is never read.
 */
export function mayRead(config: ChatWatcherConfig, platform: string, chatId: string): boolean {
  return !config.off && findChat(config, platform, chatId) !== null;
}

const escapeRegExp = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Ava is named as a whole word ("Ava, ..." / "@ava" / "hey Ava"), not inside another word ("Java", "Avatar"). */
export function namesAva(text: string, names: string[]): boolean {
  return names.some(name => {
    const clean = name.trim().replace(/^@/, '');
    if (!clean) return false;
    return new RegExp(`(?<![\\p{L}\\p{N}_])@?${escapeRegExp(clean)}(?![\\p{L}\\p{N}_])`, 'iu').test(text);
  });
}

const QUESTION_WORD = /^\s*(how|what|why|when|where|which|who|can|could|does|do|is|are|will|would|should|any)\b/i;

/** A direct question: ends in "?" or opens with a question word. */
export function looksLikeQuestion(text: string): boolean {
  return text.includes('?') || QUESTION_WORD.test(text);
}

export function asksAboutProduct(text: string, productTerms: string[]): boolean {
  if (!looksLikeQuestion(text)) return false;
  const lower = text.toLowerCase();
  return productTerms.some(term => {
    const clean = term.trim().toLowerCase();
    return clean !== '' && lower.includes(clean);
  });
}

/**
 * The "stay away unless needed" rule. Replies only when ALL hold: the kill switch is off, the chat is on the
 * allowlist, the message is not from Ava or the owner, Ava is named or a product question is asked, and the chat
 * is under its rate limit. The order puts the allowlist before anything is looked at in `event.text`.
 * `recentReplies` are the times (ms) of Ava's earlier replies in this chat.
 */
export function shouldReply(
  event: ChatEvent,
  config: ChatWatcherConfig,
  recentReplies: readonly number[],
  now: number = event.time,
): Decision {
  if (config.off) return { reply: false, reason: 'kill_switch' };
  const chat = findChat(config, event.platform, event.chatId);
  if (!chat) return { reply: false, reason: 'not_allowlisted' };
  if (event.fromSelf) return { reply: false, reason: 'from_self' };
  const sender = event.sender.trim().toLowerCase();
  if (sender && config.ownSenders.some(own => own.trim().toLowerCase() === sender)) {
    return { reply: false, reason: 'from_owner' };
  }
  const text = event.text.trim();
  if (!text) return { reply: false, reason: 'empty' };
  const named = event.mentionsAva === true || namesAva(text, config.names);
  const product = !named && asksAboutProduct(text, config.productTerms);
  if (!named && !product) return { reply: false, reason: 'not_addressed' };
  const inWindow = recentReplies.filter(time => now - time < config.rate.windowMs).length;
  if (inWindow >= config.rate.max) return { reply: false, reason: 'rate_limited' };
  return { reply: true, mode: chat.mode, why: named ? 'named' : 'product_question' };
}

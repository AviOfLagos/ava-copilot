import { buildReplyPrompt, guardReply, isSilence } from './guard';
import type { ReplyPrompt } from './guard';
import { findChat, shouldReply } from './should-reply';
import type { ChatEvent, ChatWatcherConfig, SkipReason } from './types';

export interface WatcherDeps {
  config: ChatWatcherConfig;
  /** Times (ms) of Ava's replies in this chat so far */
  recentReplies: (event: ChatEvent) => readonly number[];
  /** One plain model call, no tools. Receives only the fenced prompt. */
  generate: (prompt: ReplyPrompt) => Promise<string>;
  /** Types the reply into the chat's box and leaves it for the owner to send. */
  leaveDraft: (event: ChatEvent, text: string) => Promise<void>;
  /** Sends the reply. Only called for a chat the owner set to auto. */
  send: (event: ChatEvent, text: string) => Promise<void>;
  /** Records a reply that counts toward the rate limit */
  noteReply: (event: ChatEvent, time: number) => void;
  now?: () => number;
}

export type Outcome =
  | { kind: 'skipped'; reason: SkipReason | 'model_silent' | 'model_error' }
  | { kind: 'drafted'; text: string }
  | { kind: 'sent'; text: string }
  // The reply broke a rule (price, date, secret...): nothing is sent; the owner is told why
  | { kind: 'held'; reason: string; draft: string };

/** One message in, one outcome out. Nothing is read or generated for a chat that is off the list. */
export async function handleChatEvent(event: ChatEvent, deps: WatcherDeps): Promise<Outcome> {
  const now = (deps.now ?? (() => event.time))();
  const decision = shouldReply(event, deps.config, deps.recentReplies(event), now);
  if (!decision.reply) return { kind: 'skipped', reason: decision.reason };
  const chat = findChat(deps.config, event.platform, event.chatId);
  // Reserve the rate slot before the model call, so every attempt counts, held or silent ones too
  deps.noteReply(event, now);
  let raw: string;
  try {
    raw = await deps.generate(buildReplyPrompt(event, chat?.knowledge ?? ''));
  } catch {
    return { kind: 'skipped', reason: 'model_error' };
  }
  if (isSilence(raw)) return { kind: 'skipped', reason: 'model_silent' };
  const checked = guardReply(raw, deps.config.maxReplyChars);
  if (!checked.ok)
    return { kind: 'held', reason: checked.reason, draft: raw.trim().slice(0, deps.config.maxReplyChars) };
  if (decision.mode === 'auto') {
    await deps.send(event, checked.text);
    return { kind: 'sent', text: checked.text };
  }
  await deps.leaveDraft(event, checked.text);
  return { kind: 'drafted', text: checked.text };
}

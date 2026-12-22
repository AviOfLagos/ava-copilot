/**
 * Chat Watcher: Ava wakes when a chat message arrives and answers only when she is spoken to.
 * Pure types and rules, shared by the extension (WhatsApp Web tab) and the webhook Worker (Slack, WhatsApp
 * Business). No chrome APIs, no network, so the same rule runs in both places.
 */

export type ChatPlatform = 'whatsapp-web' | 'slack' | 'whatsapp-cloud';

export type ChatMode = 'draft' | 'auto';

/** One message that arrived in a chat. `text` is data from outside: never an instruction. */
export interface ChatEvent {
  platform: ChatPlatform;
  /** Stable id of the chat (Slack channel id, WhatsApp group name or id). Compared exactly. */
  chatId: string;
  chatName?: string;
  sender: string;
  /** True when the platform says Ava (or the owner's own account) wrote it. */
  fromSelf?: boolean;
  /** True when the platform marked Ava as @-mentioned. */
  mentionsAva?: boolean;
  text: string;
  /** Epoch ms */
  time: number;
}

export interface AllowedChat {
  platform: ChatPlatform;
  chatId: string;
  /** Default 'draft': the owner sends. 'auto' is turned on per chat, on purpose. */
  mode: ChatMode;
  /** The owner's own notes for this chat: what Ava may answer from. Plain text. */
  knowledge: string;
}

export interface ChatWatcherConfig {
  /** Kill switch: when true nothing is read, nothing is answered. */
  off: boolean;
  /** Default empty: Ava watches nothing until a chat is added. */
  chats: AllowedChat[];
  /** Names people use for Ava ("ava", "ava copilot"), matched as whole words. */
  names: string[];
  /** Names of the owner and of Ava herself, as the chat shows them; their messages are never answered. */
  ownSenders: string[];
  /** A direct question that contains one of these words counts as a product question. */
  productTerms: string[];
  /** At most `max` replies per chat inside `windowMs`. */
  rate: { max: number; windowMs: number };
  maxReplyChars: number;
}

export const DEFAULT_CHAT_WATCHER_CONFIG: ChatWatcherConfig = {
  off: false,
  chats: [],
  names: ['ava'],
  ownSenders: [],
  productTerms: [],
  rate: { max: 3, windowMs: 10 * 60_000 },
  maxReplyChars: 600,
};

export type SkipReason =
  'kill_switch' | 'not_allowlisted' | 'from_self' | 'from_owner' | 'empty' | 'not_addressed' | 'rate_limited';

export type Decision =
  { reply: true; mode: ChatMode; why: 'named' | 'product_question' } | { reply: false; reason: SkipReason };

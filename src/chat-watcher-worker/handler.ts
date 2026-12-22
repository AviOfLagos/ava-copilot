import { cleanChatWatcherConfig, handleChatEvent } from '../shared/lib/chat-watcher';
import type { ChatEvent, ChatWatcherConfig, Outcome, ReplyPrompt } from '../shared/lib/chat-watcher';

/**
 * The webhook side of the Chat Watcher (Path A): one handler for Slack and WhatsApp Business, deployable on a free
 * Cloudflare Worker. Each platform module verifies its own signature and turns the payload into `ChatEvent`s; the
 * same `handleChatEvent` the browser extension uses decides whether to answer. Nothing here is a paid service.
 */

export interface WorkerEnv {
  /** The Chat Watcher settings as JSON (a Worker secret); cleaned the same way the extension cleans its own. */
  CHAT_WATCHER_CONFIG?: string;
  SLACK_SIGNING_SECRET?: string;
  SLACK_BOT_TOKEN?: string;
  /** Slack user id of the owner: draft-mode replies are sent to them as a DM, never to the channel. */
  SLACK_OWNER_ID?: string;
  /** The bot's own Slack user id, so her own messages are never answered. */
  SLACK_BOT_USER_ID?: string;
  WHATSAPP_VERIFY_TOKEN?: string;
  WHATSAPP_APP_SECRET?: string;
  WHATSAPP_ACCESS_TOKEN?: string;
  WHATSAPP_PHONE_NUMBER_ID?: string;
  /** Workers AI binding (free tier); only used when `generate` is not injected. */
  AI?: { run: (model: string, input: unknown) => Promise<{ response?: string }> };
}

export interface Transport {
  /** Posts a reply in the chat itself (auto mode only). */
  send: (event: ChatEvent, text: string) => Promise<void>;
  /** Sends the suggested reply to the owner privately (draft mode). */
  draft: (event: ChatEvent, text: string) => Promise<void>;
}

export interface HandlerDeps {
  generate: (prompt: ReplyPrompt) => Promise<string>;
  now?: () => number;
  fetch?: typeof fetch;
}

export function loadConfig(env: WorkerEnv): ChatWatcherConfig {
  try {
    return cleanChatWatcherConfig(env.CHAT_WATCHER_CONFIG ? JSON.parse(env.CHAT_WATCHER_CONFIG) : undefined);
  } catch {
    // An unreadable config means nothing is on the list: she watches nothing
    return cleanChatWatcherConfig(undefined);
  }
}

// Replies per chat, per Worker instance. Best effort: a cold start forgets it, which can only allow one more reply.
const replies = new Map<string, number[]>();
export const resetRateMemory = () => replies.clear();
const key = (event: ChatEvent) => `${event.platform}:${event.chatId}`;

export async function handleEvents(
  events: ChatEvent[],
  env: WorkerEnv,
  transport: Transport,
  deps: HandlerDeps,
): Promise<Outcome[]> {
  const config = loadConfig(env);
  const out: Outcome[] = [];
  for (const event of events) {
    out.push(
      await handleChatEvent(event, {
        config,
        recentReplies: e => replies.get(key(e)) ?? [],
        noteReply: (e, time) =>
          replies.set(key(e), [...(replies.get(key(e)) ?? []).filter(t => time - t < config.rate.windowMs), time]),
        generate: deps.generate,
        leaveDraft: transport.draft,
        send: transport.send,
        now: deps.now,
      }),
    );
  }
  return out;
}

/** Constant-time compare of two hex strings. */
export function safeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

export async function hmacHex(secret: string, body: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(body));
  return [...new Uint8Array(sig)].map(b => b.toString(16).padStart(2, '0')).join('');
}

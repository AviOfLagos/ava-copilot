import type { WaMessage } from '../whatsapp/page';

/** A message's identity inside one chat. WhatsApp's stamp has minutes only, so sender + stamp + text together. */
export const messageKey = (message: Pick<WaMessage, 'text'> & Partial<Pick<WaMessage, 'sender' | 'stamp'>>): string =>
  `${message.sender ?? ''}|${message.stamp ?? ''}|${message.text.slice(0, 200)}`;

const MAX_KEYS = 200;

/**
 * What the watcher has already looked at, per chat. The first time a chat is seen its visible history is marked
 * as seen without being answered: Ava answers what arrives while she watches, not what was already there.
 */
export class SeenMessages {
  private byChat = new Map<string, string[]>();

  constructor(initial: Record<string, string[]> = {}) {
    for (const [chat, keys] of Object.entries(initial)) this.byChat.set(chat, keys.slice(-MAX_KEYS));
  }

  /** The messages not seen before, oldest first; they are marked seen. First sight of a chat returns none. */
  fresh<T extends Pick<WaMessage, 'text'> & Partial<Pick<WaMessage, 'sender' | 'stamp'>>>(
    chat: string,
    messages: T[],
  ): T[] {
    const first = !this.byChat.has(chat);
    const known = new Set(this.byChat.get(chat) ?? []);
    const out: T[] = [];
    const keys = this.byChat.get(chat) ?? [];
    for (const message of messages) {
      const key = messageKey(message);
      if (known.has(key)) continue;
      known.add(key);
      keys.push(key);
      if (!first) out.push(message);
    }
    this.byChat.set(chat, keys.slice(-MAX_KEYS));
    return out;
  }

  toJSON(): Record<string, string[]> {
    return Object.fromEntries(this.byChat);
  }
}

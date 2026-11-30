import type { ModelMessage } from '@src/background/llm/types';

/** The metadata type of the page-state message the navigator adds before each model call and removes after it. */
export const STATE_MESSAGE_TYPE = 'state';

export class MessageMetadata {
  tokens: number;
  message_type: string | null = null;

  constructor(tokens: number, message_type?: string | null) {
    this.tokens = tokens;
    this.message_type = message_type ?? null;
  }
}

export class ManagedMessage {
  message: ModelMessage;
  metadata: MessageMetadata;

  constructor(message: ModelMessage, metadata: MessageMetadata) {
    this.message = message;
    this.metadata = metadata;
  }
}

export class MessageHistory {
  messages: ManagedMessage[] = [];
  totalTokens = 0;

  addMessage(message: ModelMessage, metadata: MessageMetadata, position?: number): void {
    const managedMessage: ManagedMessage = {
      message,
      metadata,
    };

    if (position === undefined) {
      this.messages.push(managedMessage);
    } else {
      this.messages.splice(position, 0, managedMessage);
    }
    this.totalTokens += metadata.tokens;
  }

  removeMessage(index = -1): void {
    if (this.messages.length > 0) {
      const msg = this.messages.splice(index, 1)[0];
      this.totalTokens -= msg.metadata.tokens;
    }
  }

  /**
   * Removes the last message if it is the page-state message (tagged STATE_MESSAGE_TYPE). Any other message, a task
   * or the user's follow-up above all, is left alone: removing "the last user message" once dropped a follow-up the
   * user had just typed, because the state message of the previous turn was no longer last.
   */
  removeLastStateMessage(): boolean {
    const last = this.messages[this.messages.length - 1];
    if (!last || last.metadata.message_type !== STATE_MESSAGE_TYPE) return false;
    this.messages.pop();
    this.totalTokens -= last.metadata.tokens;
    return true;
  }

  /**
   * Get all messages
   */
  getMessages(): ModelMessage[] {
    return this.messages.map(m => m.message);
  }

  /**
   * Get total tokens in history
   */
  getTotalTokens(): number {
    return this.totalTokens;
  }

  /**
   * Remove oldest non-system message
   */
  removeOldestMessage(): void {
    for (let i = 0; i < this.messages.length; i++) {
      if (this.messages[i].message.role !== 'system') {
        const msg = this.messages.splice(i, 1)[0];
        this.totalTokens -= msg.metadata.tokens;
        break;
      }
    }
  }
}

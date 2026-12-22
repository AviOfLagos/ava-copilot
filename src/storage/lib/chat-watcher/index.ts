import { DEFAULT_CHAT_WATCHER_CONFIG } from '../../../shared/lib/chat-watcher/types';
import { cleanChatWatcherConfig } from '../../../shared/lib/chat-watcher/clean';
import type { ChatWatcherConfig } from '../../../shared/lib/chat-watcher/types';
import { StorageEnum } from '../base/enums';
import { createStorage } from '../base/base';
import type { BaseStorage } from '../base/types';

/** Chat Watcher settings (docs/chat-watcher.md): default is off the list for every chat, draft mode, kill switch off. */
const storage: BaseStorage<ChatWatcherConfig> = createStorage<ChatWatcherConfig>(
  'chat-watcher-settings',
  DEFAULT_CHAT_WATCHER_CONFIG,
  { storageEnum: StorageEnum.Local, liveUpdate: true },
);

export const chatWatcherStore = {
  ...storage,
  async getConfig(): Promise<ChatWatcherConfig> {
    return cleanChatWatcherConfig(await storage.get());
  },
  async setConfig(next: Partial<ChatWatcherConfig>): Promise<ChatWatcherConfig> {
    const clean = cleanChatWatcherConfig({ ...(await chatWatcherStore.getConfig()), ...next });
    await storage.set(clean);
    return clean;
  },
};

export { cleanChatWatcherConfig };

// Chat Watcher (docs/chat-watcher.md): Ava watches allowlisted chats in the user's WhatsApp Web tab and answers
// only when spoken to. Settings go through chat_watcher_* commands; the page observer pokes the background.
import { z } from 'zod';
import { chatWatcherStore } from '@extension/storage';
import { registerCommand } from '../registry';
import { ensureObserver, onPoke } from './watch';

const chat = z.object({
  platform: z.enum(['whatsapp-web', 'slack', 'whatsapp-cloud']),
  chatId: z.string().min(1).max(200),
  mode: z.enum(['draft', 'auto']),
  knowledge: z.string().max(6000),
});

registerCommand('chat_watcher_get', z.object({}), async (_input, context) => {
  context.reply({ type: 'chat_watcher_ok', requestId: context.requestId, config: await chatWatcherStore.getConfig() });
});

registerCommand(
  'chat_watcher_set',
  z.object({
    changes: z
      .object({
        off: z.boolean(),
        chats: z.array(chat).max(50),
        names: z.array(z.string().max(80)).max(50),
        ownSenders: z.array(z.string().max(80)).max(50),
        productTerms: z.array(z.string().max(80)).max(50),
      })
      .partial(),
  }),
  async (input, context) => {
    const config = await chatWatcherStore.setConfig(input.changes);
    void ensureObserver();
    context.reply({ type: 'chat_watcher_ok', requestId: context.requestId, config });
  },
);

chrome.runtime.onMessage.addListener((message, sender) => {
  // Only from the extension's own injected observer, in a tab
  if (message?.type !== 'chat_watcher_poke' || sender.id !== chrome.runtime.id || !sender.tab) return false;
  void onPoke();
  return false;
});

chrome.tabs.onUpdated.addListener((_tabId, info, tab) => {
  if (info.status === 'complete' && tab.url?.startsWith('https://web.whatsapp.com')) void ensureObserver();
});
void ensureObserver();

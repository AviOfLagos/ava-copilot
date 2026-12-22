import { chatWatcherStore } from '@extension/storage';
import { findChat, handleChatEvent, mayRead } from '@src/shared/lib/chat-watcher';
import type { ChatEvent, ChatWatcherConfig, Outcome, WatcherDeps } from '@src/shared/lib/chat-watcher';
import { wrapUntrustedContent } from '../agent/messages/utils';
import { generatePlainText } from '../llm/generate';
import { createLogger } from '../log';
import { lightModel } from '../models/light';
import { readOpenChat } from '../whatsapp/page';
import { whatsappSelectors } from '../whatsapp/selectors';
import { findWhatsappTab, probeTab, runInTab } from '../whatsapp/tab';
import { addInboxItem } from '../inbox/store';
import { installObserver, typeIfChat } from './observer';
import { SeenMessages } from './seen';

const logger = createLogger('ChatWatcher');
const SEEN_KEY = 'chat-watcher-seen';
const PLATFORM = 'whatsapp-web';

let seen: SeenMessages | null = null;
// Ava's replies per chat, in memory: a restart forgets them, which only ever allows one more reply, never skips a limit twice
const replies = new Map<string, number[]>();
let busy = false;

async function seenStore(): Promise<SeenMessages> {
  if (!seen) {
    const stored = (await chrome.storage.session.get(SEEN_KEY))[SEEN_KEY] as Record<string, string[]> | undefined;
    seen = new SeenMessages(stored);
  }
  return seen;
}

/** The "skipped: reason" log, local only and never with message text. */
function logSkip(chat: string, outcome: Outcome): void {
  if (outcome.kind === 'skipped') logger.info(`skipped (${chat}): ${outcome.reason}`);
  else if (outcome.kind === 'held') logger.info(`held (${chat}): ${outcome.reason}`);
  else logger.info(`${outcome.kind} (${chat})`);
}

async function generate(prompt: { system: string; user: string }): Promise<string> {
  const { chatModel } = await lightModel('draft', { sessionId: 'chat-watcher', notify: () => {} });
  // The user part already fences the chat message; wrapUntrustedContent is the extension's own marker on top
  return generatePlainText({
    chatModel,
    messages: [
      { role: 'system', content: prompt.system },
      { role: 'user', content: wrapUntrustedContent(prompt.user) },
    ],
  });
}

/** The chat's current mode if it may still be answered, else null. */
async function stillAllowed(chatId: string): Promise<'draft' | 'auto' | null> {
  const now = await chatWatcherStore.getConfig();
  return mayRead(now, PLATFORM, chatId) ? (findChat(now, PLATFORM, chatId)?.mode ?? null) : null;
}

function depsFor(
  tabId: number,
  config: ChatWatcherConfig,
  sel: Awaited<ReturnType<typeof whatsappSelectors>>,
): WatcherDeps {
  return {
    config,
    recentReplies: event => replies.get(event.chatId) ?? [],
    noteReply: (event, time) => {
      replies.set(event.chatId, [
        ...(replies.get(event.chatId) ?? []).filter(t => time - t < config.rate.windowMs),
        time,
      ]);
    },
    generate,
    // Config is read again right before anything is typed: a kill switch, a removed chat or a changed mode wins
    leaveDraft: async (event, text) => {
      if (!(await stillAllowed(event.chatId))) return;
      await runInTab(tabId, typeIfChat, { sel, chat: event.chatId, text, send: false });
    },
    // Auto mode: the owner turned it on for this chat on purpose; the output guard has already passed this text
    send: async (event, text) => {
      const mode = await stillAllowed(event.chatId);
      if (!mode) return;
      await runInTab(tabId, typeIfChat, { sel, chat: event.chatId, text, send: mode === 'auto' });
    },
  };
}

/** One poke from the page: read the open chat only if it is on the list, answer what is new in it. */
export async function onPoke(): Promise<void> {
  if (busy) return;
  busy = true;
  try {
    const config = await chatWatcherStore.getConfig();
    if (config.off || config.chats.length === 0) return;
    const tab = await findWhatsappTab();
    if (tab?.id === undefined) return;
    const sel = await whatsappSelectors();
    const probe = await probeTab(tab.id, sel);
    if (probe.state !== 'chat_open' || !probe.header) return;
    // The allowlist check comes first: a chat that is not on the list is never read
    if (!mayRead(config, PLATFORM, probe.header)) {
      logger.info('skipped: chat not on the list');
      return;
    }
    const messages = await runInTab(tab.id, readOpenChat, { sel, limit: 8 });
    const incoming = (messages ?? []).filter(message => message.from === 'them');
    const store = await seenStore();
    const fresh = store.fresh(probe.header, incoming);
    await chrome.storage.session.set({ [SEEN_KEY]: store.toJSON() });
    for (const message of fresh) {
      const current = await chatWatcherStore.getConfig();
      const deps = depsFor(tab.id, current, sel);
      const event: ChatEvent = {
        platform: PLATFORM,
        chatId: probe.header,
        chatName: probe.header,
        sender: message.sender ?? '',
        text: message.text,
        time: Date.now(),
      };
      const outcome = await handleChatEvent(event, deps);
      logSkip(probe.header, outcome);
      if (outcome.kind === 'held') {
        await addInboxItem({
          source: 'whatsapp',
          externalId: `chat-watcher:${probe.header}:${Date.now()}`,
          kind: 'alert',
          title: `Ava held a reply in ${probe.header}`,
          body: `She did not send it because it ${outcome.reason}. Nothing was typed in the chat.`,
          priority: 'low',
        }).catch(() => undefined);
      }
    }
  } catch (error) {
    logger.warning(`watch failed: ${error instanceof Error ? error.name : 'error'}`);
  } finally {
    busy = false;
  }
}

/** Puts the page observer into the user's WhatsApp Web tab when the watcher is on. Safe to call again. */
export async function ensureObserver(): Promise<void> {
  const config = await chatWatcherStore.getConfig();
  if (config.off || config.chats.length === 0) return;
  const tab = await findWhatsappTab();
  if (tab?.id === undefined) return;
  await runInTab(tab.id, installObserver, undefined as never).catch(() => undefined);
}

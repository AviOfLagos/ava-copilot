import { useEffect, useState } from 'react';
import { t } from '@extension/i18n';
import { chatWatcherStore } from '@extension/storage';
import { DEFAULT_CHAT_WATCHER_CONFIG } from '@src/shared/lib/chat-watcher';
import type { AllowedChat, ChatWatcherConfig } from '@src/shared/lib/chat-watcher';
import { Button } from '../components/ui/button';
import { Switch } from '../components/ui/switch';
import type { PanelApi } from '../registry';

const inputClass =
  'w-full min-w-0 rounded-lg border bg-card px-2 py-1 text-[13px] text-foreground outline-none placeholder:text-muted-foreground focus:border-primary/50';

/** Manual subscribe, as in the Inbox settings: no Suspense boundary wraps settings sections. */
function useConfig(): ChatWatcherConfig {
  const [config, setConfig] = useState(DEFAULT_CHAT_WATCHER_CONFIG);
  useEffect(() => {
    let live = true;
    const load = () => void chatWatcherStore.getConfig().then(value => live && setConfig(value));
    load();
    const unsubscribe = chatWatcherStore.subscribe(load);
    return () => {
      live = false;
      unsubscribe();
    };
  }, []);
  return config;
}

/**
 * Settings › Connections › Chat watcher: the kill switch, the chats Ava may read (empty by default), draft or
 * auto per chat, and the notes she answers from. Saved through the background, which owns the store.
 */
export default function ChatWatcherSettings({ api }: { api: PanelApi }) {
  const config = useConfig();
  const [name, setName] = useState('');
  const save = (changes: Partial<ChatWatcherConfig>) => void api.request({ type: 'chat_watcher_set', changes });
  const setChat = (index: number, change: Partial<AllowedChat>) =>
    save({ chats: config.chats.map((chat, i) => (i === index ? { ...chat, ...change } : chat)) });
  const add = () => {
    const chatId = name.trim();
    if (!chatId || config.chats.some(chat => chat.chatId.toLowerCase() === chatId.toLowerCase())) return;
    save({ chats: [...config.chats, { platform: 'whatsapp-web', chatId, mode: 'draft', knowledge: '' }] });
    setName('');
  };
  return (
    <div className="flex flex-col gap-3 px-3 py-2.5">
      <p className="text-muted-foreground text-[12px]">{t('chatw_intro')}</p>
      <label className="flex items-center justify-between gap-3 text-[13px]">
        <span>{t('chatw_off')}</span>
        <Switch checked={config.off} onChange={off => save({ off })} label={t('chatw_off')} />
      </label>
      {config.chats.length === 0 && <p className="text-muted-foreground text-[12px]">{t('chatw_empty')}</p>}
      {config.chats.map((chat, index) => (
        <div key={`${chat.platform}:${chat.chatId}`} className="flex flex-col gap-1.5 rounded-lg border p-2">
          <div className="flex items-center justify-between gap-2 text-[13px]">
            <span className="truncate font-medium">{chat.chatId}</span>
            <Button
              size="sm"
              variant="ghost"
              onClick={() => save({ chats: config.chats.filter((_, i) => i !== index) })}
              aria-label={`${t('chatw_remove')} ${chat.chatId}`}>
              {t('chatw_remove')}
            </Button>
          </div>
          <label className="flex items-center justify-between gap-2 text-[12px]">
            <span>{t('chatw_auto')}</span>
            <Switch
              checked={chat.mode === 'auto'}
              onChange={on => setChat(index, { mode: on ? 'auto' : 'draft' })}
              label={`${t('chatw_auto')} ${chat.chatId}`}
            />
          </label>
          <textarea
            className={inputClass}
            rows={3}
            defaultValue={chat.knowledge}
            placeholder={t('chatw_notes')}
            aria-label={`${t('chatw_notes')} ${chat.chatId}`}
            onBlur={event => event.target.value !== chat.knowledge && setChat(index, { knowledge: event.target.value })}
          />
        </div>
      ))}
      <div className="flex gap-2">
        <input
          className={inputClass}
          value={name}
          onChange={event => setName(event.target.value)}
          onKeyDown={event => event.key === 'Enter' && add()}
          placeholder={t('chatw_add_placeholder')}
          aria-label={t('chatw_add_placeholder')}
        />
        <Button size="sm" onClick={add}>
          {t('chatw_add')}
        </Button>
      </div>
      <p className="text-muted-foreground text-[11px]">{t('chatw_limits')}</p>
    </div>
  );
}

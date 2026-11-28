import { useCallback, useEffect, useState } from 'react';
import { t } from '@extension/i18n';
import type { WhatsAppFolder } from '@src/shared/lib/protocol/companion';
import { Button } from '../components/ui/button';
import type { PanelApi } from '../registry';

const inputClass =
  'w-full min-w-0 rounded-lg border bg-card px-2 py-1 text-[13px] text-foreground outline-none placeholder:text-muted-foreground focus:border-primary/50';

/**
 * The folders of this Mac whose files Ava may send him on WhatsApp (#204). Only he adds them, here; the first file
 * from each still waits for his "yes" in the chat.
 */
export default function SharedFolders({ api }: { api: PanelApi }) {
  const [folders, setFolders] = useState<WhatsAppFolder[] | null>(null);
  const [path, setPath] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const send = useCallback(
    async (action: 'list' | 'add' | 'remove', folder?: string) => {
      setBusy(true);
      setError(null);
      try {
        const reply = await api.request<{ folders: WhatsAppFolder[] }>(
          { type: 'wava_folders', action, ...(folder ? { path: folder } : {}) },
          10_000,
        );
        setFolders(reply.folders);
        return true;
      } catch (caught) {
        setError(caught instanceof Error ? caught.message : String(caught));
        return false;
      } finally {
        setBusy(false);
      }
    },
    [api],
  );

  useEffect(() => {
    void send('list');
  }, [send]);

  return (
    <div className="flex flex-col gap-1.5 px-3 py-2.5" data-wava-folders>
      <p className="text-[13px]">{t('wava_settings_folders_title')}</p>
      <p className="text-muted-foreground text-[11px]">{t('wava_settings_folders_hint')}</p>
      {folders?.length ? (
        <ul className="flex flex-col gap-1">
          {folders.map(folder => (
            <li key={folder.path} className="flex items-center justify-between gap-2 text-[12.5px]">
              <span className="min-w-0 truncate font-mono" title={folder.path}>
                {folder.path}
              </span>
              <span className="text-muted-foreground shrink-0 text-[11px]">
                {folder.confirmed ? t('wava_settings_folders_confirmed') : t('wava_settings_folders_firstAsks')}
              </span>
              <Button
                variant="ghost"
                size="sm"
                disabled={busy}
                aria-label={t('wava_settings_folders_remove', [folder.path])}
                onClick={() => void send('remove', folder.path)}>
                {t('wava_settings_folders_removeShort')}
              </Button>
            </li>
          ))}
        </ul>
      ) : folders ? (
        <p className="text-muted-foreground text-[11.5px]">{t('wava_settings_folders_none')}</p>
      ) : null}
      <form
        className="flex items-center gap-2"
        onSubmit={event => {
          event.preventDefault();
          if (path.trim()) void send('add', path.trim()).then(added => added && setPath(''));
        }}>
        <input
          className={inputClass}
          value={path}
          placeholder="~/Downloads"
          aria-label={t('wava_settings_folders_add')}
          onChange={event => setPath(event.target.value.slice(0, 1000))}
        />
        <Button type="submit" variant="glass" size="sm" disabled={busy || !path.trim()}>
          {t('wava_settings_folders_add')}
        </Button>
      </form>
      {error ? <p className="text-destructive text-[11.5px]">{error}</p> : null}
    </div>
  );
}

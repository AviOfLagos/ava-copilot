import { useCallback, useEffect, useState } from 'react';
import { t } from '@extension/i18n';
import type { WhatsAppGuest, WhatsAppJoinCode } from '@src/shared/lib/protocol/companion';
import { Button } from '../components/ui/button';
import type { PanelApi } from '../registry';

const inputClass =
  'w-full min-w-0 rounded-lg border bg-card px-2 py-1 text-[13px] text-foreground outline-none placeholder:text-muted-foreground focus:border-primary/50';

const day = (at: number) => new Date(at).toLocaleDateString();

/**
 * Who else may talk to Ava on WhatsApp (#205): his join codes, and the people who joined with one. Only he makes a
 * code or lets a paused guest back in, here; guests get words back and nothing else.
 */
export default function Guests({ api }: { api: PanelApi }) {
  const [codes, setCodes] = useState<WhatsAppJoinCode[] | null>(null);
  const [guests, setGuests] = useState<WhatsAppGuest[] | null>(null);
  const [typed, setTyped] = useState('');
  const [singleUse, setSingleUse] = useState(false);
  const [hours, setHours] = useState(24);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const run = useCallback(async (work: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await work();
      return true;
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught));
      return false;
    } finally {
      setBusy(false);
    }
  }, []);

  const codesDo = useCallback(
    (request: { action: 'list' | 'create' | 'revoke'; code?: string; hours?: number; singleUse?: boolean }) =>
      run(async () => {
        const reply = await api.request<{ codes: WhatsAppJoinCode[] }>({ type: 'wava_join_codes', ...request }, 10_000);
        setCodes(reply.codes);
      }),
    [api, run],
  );

  const guestsDo = useCallback(
    (action: 'list' | 'pause' | 'resume' | 'remove', guestId?: string) =>
      run(async () => {
        const reply = await api.request<{ guests: WhatsAppGuest[] }>(
          { type: 'wava_guests', action, ...(guestId ? { guestId } : {}) },
          10_000,
        );
        setGuests(reply.guests);
      }),
    [api, run],
  );

  useEffect(() => {
    void codesDo({ action: 'list' });
    void guestsDo('list');
  }, [codesDo, guestsDo]);

  return (
    <div className="flex flex-col gap-1.5 px-3 py-2.5" data-wava-guests>
      <p className="text-[13px]">{t('wava_settings_guests_title')}</p>
      <p className="text-muted-foreground text-[11px]">{t('wava_settings_guests_hint')}</p>

      {codes?.length ? (
        <ul className="flex flex-col gap-1">
          {codes.map(code => (
            <li key={code.code} className="flex items-center justify-between gap-2 text-[12.5px]">
              <span className="min-w-0 select-all truncate font-mono">{code.code}</span>
              <span className="text-muted-foreground shrink-0 text-[11px]">
                {[
                  code.singleUse ? t('wava_settings_guests_once') : null,
                  code.until ? t('wava_settings_guests_until', [day(code.until)]) : t('wava_settings_guests_noEnd'),
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </span>
              <Button
                variant="ghost"
                size="sm"
                disabled={busy}
                aria-label={t('wava_settings_guests_revoke', [code.code])}
                onClick={() => void codesDo({ action: 'revoke', code: code.code })}>
                {t('wava_settings_guests_revokeShort')}
              </Button>
            </li>
          ))}
        </ul>
      ) : codes ? (
        <p className="text-muted-foreground text-[11.5px]">{t('wava_settings_guests_noCodes')}</p>
      ) : null}

      <form
        className="flex flex-wrap items-center gap-2"
        onSubmit={event => {
          event.preventDefault();
          void codesDo({ action: 'create', code: typed.trim() || undefined, hours, singleUse }).then(
            made => made && setTyped(''),
          );
        }}>
        <input
          className={inputClass}
          value={typed}
          placeholder={t('wava_settings_guests_codePlaceholder')}
          aria-label={t('wava_settings_guests_codePlaceholder')}
          onChange={event => setTyped(event.target.value.slice(0, 40))}
        />
        <select
          className="rounded-lg border bg-card px-1.5 py-1 text-[12px]"
          value={hours}
          aria-label={t('wava_settings_guests_lasts')}
          onChange={event => setHours(Number(event.target.value))}>
          <option value={24}>{t('wava_settings_guests_day')}</option>
          <option value={24 * 7}>{t('wava_settings_guests_week')}</option>
          <option value={0}>{t('wava_settings_guests_noEnd')}</option>
        </select>
        <label className="flex items-center gap-1 text-[12px]">
          <input type="checkbox" checked={singleUse} onChange={event => setSingleUse(event.target.checked)} />
          {t('wava_settings_guests_once')}
        </label>
        <Button type="submit" variant="glass" size="sm" disabled={busy}>
          {t('wava_settings_guests_make')}
        </Button>
      </form>

      {guests?.length ? (
        <ul className="mt-1 flex flex-col gap-1">
          {guests.map(guest => (
            <li key={guest.id} className="flex items-center justify-between gap-2 text-[12.5px]">
              <span className="min-w-0 truncate" title={guest.name}>
                {guest.name}
              </span>
              <span className="text-muted-foreground shrink-0 text-[11px]">
                {guest.paused
                  ? t('wava_settings_guests_paused')
                  : t('wava_settings_guests_joined', [day(guest.joinedAt)])}
              </span>
              <Button
                variant="ghost"
                size="sm"
                disabled={busy}
                onClick={() => void guestsDo(guest.paused ? 'resume' : 'pause', guest.id)}>
                {guest.paused ? t('wava_settings_guests_resume') : t('wava_settings_guests_pause')}
              </Button>
              <Button
                variant="ghost"
                size="sm"
                disabled={busy}
                aria-label={t('wava_settings_guests_remove', [guest.name])}
                onClick={() => void guestsDo('remove', guest.id)}>
                {t('wava_settings_guests_removeShort')}
              </Button>
            </li>
          ))}
        </ul>
      ) : guests ? (
        <p className="text-muted-foreground text-[11.5px]">{t('wava_settings_guests_none')}</p>
      ) : null}
      {error ? <p className="text-destructive text-[11.5px]">{error}</p> : null}
    </div>
  );
}

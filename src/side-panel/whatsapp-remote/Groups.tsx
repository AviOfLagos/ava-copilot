import { useCallback, useEffect, useState } from 'react';
import { t } from '@extension/i18n';
import type { WhatsAppGroup } from '@src/shared/lib/protocol/companion';
import { Button } from '../components/ui/button';
import type { PanelApi } from '../registry';

/** The last 7 days of a group that is on, in one line of counts. */
function summary(group: WhatsAppGroup): string {
  if (!group.days.length) return t('wava_settings_groups_quiet');
  const sum = (pick: (day: WhatsAppGroup['days'][number]) => number) =>
    group.days.reduce((total, day) => total + pick(day), 0);
  const people = Math.max(...group.days.map(day => day.active));
  return t('wava_settings_groups_week', [
    String(sum(day => day.messages)),
    String(people),
    String(sum(day => day.mentions)),
    String(sum(day => day.answered)),
  ]);
}

/**
 * The WhatsApp groups Ava's number is in (#20). Ava reads only the ones turned on here, answers there only when
 * @mentioned or replied to, takes no instruction from anyone in them, and keeps counts, never words.
 */
export default function Groups({ api }: { api: PanelApi }) {
  const [groups, setGroups] = useState<WhatsAppGroup[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const send = useCallback(
    async (action: 'list' | 'on' | 'off', groupId?: string) => {
      setBusy(true);
      setError(null);
      try {
        const reply = await api.request<{ groups: WhatsAppGroup[] }>(
          { type: 'wava_groups', action, ...(groupId ? { groupId } : {}) },
          25_000,
        );
        setGroups(reply.groups);
      } catch (caught) {
        setError(caught instanceof Error ? caught.message : String(caught));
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
    <div className="flex flex-col gap-1.5 px-3 py-2.5" data-wava-groups>
      <p className="text-[13px]">{t('wava_settings_groups_title')}</p>
      <p className="text-muted-foreground text-[11px]">{t('wava_settings_groups_hint')}</p>
      {groups?.length ? (
        <ul className="flex flex-col gap-1.5">
          {groups.map(group => (
            <li key={group.id} className="flex items-center justify-between gap-2 text-[12.5px]">
              <span className="flex min-w-0 flex-col">
                <span className="truncate" title={group.name}>
                  {group.name}
                </span>
                <span className="text-muted-foreground truncate text-[11px]">
                  {group.on ? summary(group) : t('wava_settings_groups_people', [String(group.size)])}
                </span>
              </span>
              <Button
                variant={group.on ? 'ghost' : 'glass'}
                size="sm"
                disabled={busy}
                aria-pressed={group.on}
                aria-label={t(group.on ? 'wava_settings_groups_turnOff' : 'wava_settings_groups_turnOn', [group.name])}
                onClick={() => void send(group.on ? 'off' : 'on', group.id)}>
                {group.on ? t('wava_settings_groups_offShort') : t('wava_settings_groups_onShort')}
              </Button>
            </li>
          ))}
        </ul>
      ) : groups ? (
        <p className="text-muted-foreground text-[11.5px]">{t('wava_settings_groups_none')}</p>
      ) : null}
      {error ? <p className="text-destructive text-[11.5px]">{error}</p> : null}
    </div>
  );
}

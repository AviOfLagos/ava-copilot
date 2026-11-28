import { useCallback, useEffect, useState } from 'react';
import { t } from '@extension/i18n';
import type { WhatsAppGroup, WhatsAppGroupMember } from '@src/shared/lib/protocol/companion';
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

const inputClass =
  'w-full min-w-0 rounded-lg border bg-card px-2 py-1 text-[13px] text-foreground outline-none placeholder:text-muted-foreground focus:border-primary/50';

type AdminAction = 'join' | 'leave' | 'members' | 'remove' | 'promote' | 'demote' | 'rename';

/** One group's own changes, open under it: rename, members, leave. Each is his click, and only his. */
function Manage({
  group,
  busy,
  admin,
}: {
  group: WhatsAppGroup;
  busy: boolean;
  admin: (request: {
    action: AdminAction;
    groupId?: string;
    memberIds?: string[];
    text?: string;
  }) => Promise<WhatsAppGroupMember[] | null>;
}) {
  const [members, setMembers] = useState<WhatsAppGroupMember[] | null>(null);
  const [name, setName] = useState(group.name);
  const change = (action: AdminAction, member: WhatsAppGroupMember) =>
    void admin({ action, groupId: group.id, memberIds: [member.id] }).then(list => list && setMembers(list));
  return (
    <div className="ml-2 flex flex-col gap-1.5 border-l pl-2">
      <form
        className="flex items-center gap-2"
        onSubmit={event => {
          event.preventDefault();
          if (name.trim() && name.trim() !== group.name)
            void admin({ action: 'rename', groupId: group.id, text: name.trim() });
        }}>
        <input
          className={inputClass}
          value={name}
          aria-label={t('wava_settings_groups_rename')}
          onChange={event => setName(event.target.value.slice(0, 100))}
        />
        <Button type="submit" variant="ghost" size="sm" disabled={busy}>
          {t('wava_settings_groups_rename')}
        </Button>
      </form>
      <div className="flex gap-2">
        <Button
          variant="ghost"
          size="sm"
          disabled={busy}
          onClick={() => void admin({ action: 'members', groupId: group.id }).then(list => list && setMembers(list))}>
          {t('wava_settings_groups_members')}
        </Button>
        <Button
          variant="ghost"
          size="sm"
          disabled={busy}
          onClick={() => void admin({ action: 'leave', groupId: group.id })}>
          {t('wava_settings_groups_leave')}
        </Button>
      </div>
      {members ? (
        <ul className="flex max-h-48 flex-col gap-0.5 overflow-y-auto">
          {members.map(member => (
            <li key={member.id} className="flex items-center justify-between gap-2 text-[12px]">
              <span className="min-w-0 truncate font-mono">
                {member.ava
                  ? t('wava_settings_groups_ava')
                  : member.owner
                    ? t('wava_settings_groups_you')
                    : member.label}
                {member.admin ? ` · ${t('wava_settings_groups_admin')}` : ''}
              </span>
              {member.ava || member.owner ? null : (
                <span className="flex shrink-0 gap-1">
                  <Button
                    variant="ghost"
                    size="sm"
                    disabled={busy}
                    onClick={() => change(member.admin ? 'demote' : 'promote', member)}>
                    {member.admin ? t('wava_settings_groups_demote') : t('wava_settings_groups_promote')}
                  </Button>
                  <Button
                    variant="ghost"
                    size="sm"
                    disabled={busy}
                    aria-label={t('wava_settings_groups_removeMember', [member.label])}
                    onClick={() => change('remove', member)}>
                    {t('wava_settings_groups_removeShort')}
                  </Button>
                </span>
              )}
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

/**
 * The WhatsApp groups Ava's number is in (#20). Ava reads only the ones turned on here, answers there only when
 * @mentioned or replied to, takes no instruction from anyone in them, and keeps counts, never words.
 */
export default function Groups({ api }: { api: PanelApi }) {
  const [groups, setGroups] = useState<WhatsAppGroup[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [invite, setInvite] = useState('');
  const [open, setOpen] = useState<string | null>(null);

  const admin = useCallback(
    async (request: {
      action: AdminAction;
      groupId?: string;
      memberIds?: string[];
      text?: string;
      invite?: string;
    }) => {
      setBusy(true);
      setError(null);
      try {
        const reply = await api.request<{ groups: WhatsAppGroup[]; members?: WhatsAppGroupMember[] }>(
          { type: 'wava_group_admin', ...request },
          35_000,
        );
        setGroups(reply.groups);
        return reply.members ?? null;
      } catch (caught) {
        setError(caught instanceof Error ? caught.message : String(caught));
        return null;
      } finally {
        setBusy(false);
      }
    },
    [api],
  );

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
            <li key={group.id} className="flex flex-col gap-1">
              <div className="flex items-center justify-between gap-2 text-[12.5px]">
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
                  aria-label={t(group.on ? 'wava_settings_groups_turnOff' : 'wava_settings_groups_turnOn', [
                    group.name,
                  ])}
                  onClick={() => void send(group.on ? 'off' : 'on', group.id)}>
                  {group.on ? t('wava_settings_groups_offShort') : t('wava_settings_groups_onShort')}
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  aria-expanded={open === group.id}
                  onClick={() => setOpen(open === group.id ? null : group.id)}>
                  {t('wava_settings_groups_manage')}
                </Button>
              </div>
              {open === group.id ? <Manage key={group.id} group={group} busy={busy} admin={admin} /> : null}
            </li>
          ))}
        </ul>
      ) : groups ? (
        <p className="text-muted-foreground text-[11.5px]">{t('wava_settings_groups_none')}</p>
      ) : null}
      <form
        className="flex items-center gap-2"
        onSubmit={event => {
          event.preventDefault();
          if (invite.trim())
            void admin({ action: 'join', invite: invite.trim() }).then(joined => joined && setInvite(''));
        }}>
        <input
          className={inputClass}
          value={invite}
          placeholder="chat.whatsapp.com/…"
          aria-label={t('wava_settings_groups_join')}
          onChange={event => setInvite(event.target.value.slice(0, 200))}
        />
        <Button type="submit" variant="glass" size="sm" disabled={busy || !invite.trim()}>
          {t('wava_settings_groups_join')}
        </Button>
      </form>
      <p className="text-muted-foreground text-[11px]">{t('wava_settings_groups_digest')}</p>
      {error ? <p className="text-destructive text-[11.5px]">{error}</p> : null}
    </div>
  );
}

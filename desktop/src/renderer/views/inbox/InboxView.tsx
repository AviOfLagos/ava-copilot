import { ArrowLeft } from 'lucide-react';
import { DESKTOP_WORK_ROUTES, desktopInboxViewReplySchema } from '@protocol';
import type { DesktopInboxItem } from '@protocol';
import { useEffect, useState } from 'react';
import { z } from 'zod';
import type { ViewProps } from '../registry';
import { Page, Status, callView, useView } from '../ui';
import './work.css';
import { PENDING, ago, filterInbox, freshness, inboxWaiting, sourceLabel, waitsForAnswer } from './work-text';
import type { InboxFilter } from './work-text';
import { Icon } from '../../icons';

// What the rail's badge shows between reads
let waiting: number | null = null;
export const inboxCount = () => waiting;
export const keepInboxCount = (items: readonly DesktopInboxItem[]) => {
  waiting = inboxWaiting(items);
};

const setReply = z.object({ ok: z.literal(true) });

/**
 * The Inbox in the Ava window, as the extension's Inbox (docs/desktop-port.md §3): what agents, routines and
 * connectors left for him. Read and done change here and reach the browser's Inbox on its next tick; an approval is
 * answered in the browser, where the gate is.
 */
export function InboxView({ active }: ViewProps) {
  const { loaded, reload } = useView(DESKTOP_WORK_ROUTES.inboxList, desktopInboxViewReplySchema, {
    active,
    everyMs: 5000,
  });
  const [filter, setFilter] = useState<InboxFilter>('all');
  const [openId, setOpenId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const now = Date.now();

  useEffect(() => {
    if (loaded.state === 'ok') keepInboxCount(loaded.data.items);
  }, [loaded]);

  const set = async (id: string, status: 'unread' | 'read' | 'done') => {
    setError(null);
    try {
      await callView(DESKTOP_WORK_ROUTES.inboxSet, { id, status }, setReply);
    } catch (failure) {
      setError((failure as Error).message);
    }
    reload();
  };

  return (
    <Page>
      <Status loaded={loaded}>
        {data => {
          const open = openId ? data.items.find(item => item.id === openId) : undefined;
          const note = freshness(data);
          if (open) {
            return (
              <InboxDetail
                item={open}
                now={now}
                error={error}
                onBack={() => setOpenId(null)}
                onSet={status => void set(open.id, status)}
              />
            );
          }
          const shown = filterInbox(data.items, filter);
          return (
            <>
              <header className="work-head">
                <h1>Inbox</h1>
                <p className="muted">{data.unread > 0 ? `${data.unread} unread.` : 'Nothing waiting right now.'}</p>
              </header>
              {note ? <div className="note note-wide">{note}</div> : null}
              {error ? <div className="note note-error note-wide">{error}</div> : null}
              <div className="chips work-filters" role="group" aria-label="Show">
                {(
                  [
                    ['all', 'All'],
                    ['unread', 'Unread'],
                    ['approvals', 'Approvals'],
                  ] as const
                ).map(([value, label]) => (
                  <button
                    key={value}
                    type="button"
                    className={filter === value ? 'chip chip-on' : 'chip'}
                    aria-pressed={filter === value}
                    onClick={() => setFilter(value)}>
                    {label}
                  </button>
                ))}
              </div>
              {shown.length === 0 ? (
                <div className="empty-line">
                  <strong>Nothing here</strong>
                  <span className="muted">
                    Agents, routines and connectors leave what needs you here: messages, approvals, results and alerts.
                  </span>
                </div>
              ) : (
                <ul className="work-list" aria-label="Inbox">
                  {shown.map(item => (
                    <li key={item.id}>
                      <button
                        type="button"
                        className={item.status === 'unread' ? 'work-item work-unread' : 'work-item'}
                        onClick={() => {
                          setOpenId(item.id);
                          if (item.status === 'unread') void set(item.id, 'read');
                        }}>
                        <span className={`work-dot ${tone(item)}`} aria-hidden />
                        <span className="work-words">
                          <span className="work-title">{item.title}</span>
                          <span className="work-meta muted">
                            {sourceLabel(item.from)} · {ago(item.updatedAt, now)}
                          </span>
                        </span>
                        {waitsForAnswer(item) ? <span className="chip chip-hold">Approval</span> : null}
                        {item.status === 'snoozed' ? <span className="chip">Snoozed</span> : null}
                        {item.pending ? <span className="chip chip-muted">{PENDING}</span> : null}
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </>
          );
        }}
      </Status>
    </Page>
  );
}

function tone(item: DesktopInboxItem): string {
  if (waitsForAnswer(item)) return 'work-dot-hold';
  if (item.priority === 'high') return 'work-dot-high';
  return '';
}

function InboxDetail({
  item,
  now,
  error,
  onBack,
  onSet,
}: {
  item: DesktopInboxItem;
  now: number;
  error: string | null;
  onBack: () => void;
  onSet: (status: 'unread' | 'done') => void;
}) {
  return (
    <article className="work-detail">
      <button type="button" className="ghost" onClick={onBack}>
        <Icon icon={ArrowLeft} size={14} />
        Back
      </button>
      <h1>{item.title}</h1>
      <p className="muted">
        {sourceLabel(item.from)} · {ago(item.updatedAt, now)}
        {item.priority === 'high' ? ' · High priority' : ''}
        {item.pending ? ` · ${PENDING}` : ''}
      </p>
      {error ? <div className="note note-error note-wide">{error}</div> : null}
      {/* From outside: shown as text, never as markup */}
      {item.body ? <p className="work-body">{item.body}</p> : null}
      {waitsForAnswer(item) ? (
        <div className="note note-hold note-wide">
          This waits for your answer. Approve or Decline it in the browser’s Inbox, where Ava checks what it would do.
        </div>
      ) : (
        <div className="actions">
          {item.status !== 'done' ? (
            <button type="button" className="primary" onClick={() => onSet('done')}>
              Mark done
            </button>
          ) : null}
          <button type="button" className="ghost" onClick={() => onSet('unread')}>
            Mark unread
          </button>
        </div>
      )}
    </article>
  );
}

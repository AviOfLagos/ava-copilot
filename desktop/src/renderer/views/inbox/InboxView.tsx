import { ArrowLeft, Inbox } from 'lucide-react';
import {
  DESKTOP_AGENT_DM_ROUTES,
  DESKTOP_WORK_ROUTES,
  agentDmThreadsReplySchema,
  desktopInboxReadAllReplySchema,
  desktopInboxViewReplySchema,
} from '@protocol';
import type { DesktopInboxItem } from '@protocol';
import { useEffect, useRef, useState } from 'react';
import { z } from 'zod';
import type { ViewProps } from '../registry';
import { callView, Empty, Page, Status, useView } from '../ui';
import './work.css';
import { PENDING, ago, filterInbox, freshness, inboxWaiting, sourceLabel, waitsForAnswer } from './work-text';
import type { InboxFilter } from './work-text';
import { Icon } from '../../icons';
import { useFocusRequest } from '../focus';
import { focusOutcome } from './work-text';
import { AgentDm, TeamList } from './TeamDms';
import { teamUnread } from './team-text';

// What the rail's badge shows between reads: what waits on him, and the agents' answers he has not read (#47)
let waiting: number | null = null;
let teamWaiting = 0;
export const inboxCount = () => (waiting === null ? null : waiting + teamWaiting);
export const keepInboxCount = (items: readonly DesktopInboxItem[]) => {
  waiting = inboxWaiting(items);
};

const setReply = z.object({ ok: z.literal(true) });

/**
 * The Inbox in the Ava window, as the extension's Inbox (docs/desktop-port.md §3): what agents, routines and
 * connectors left for him. Read and done change here and reach the browser's Inbox on its next tick; an approval is
 * answered in the browser, where the gate is.
 */
export function InboxView({ active, openChat, go }: ViewProps) {
  const { loaded, reload } = useView(DESKTOP_WORK_ROUTES.inboxList, desktopInboxViewReplySchema, {
    active,
    everyMs: 5000,
  });
  // The team's DMs (#47): read beside the Inbox, and one open in its place
  const team = useView(DESKTOP_AGENT_DM_ROUTES.threads, agentDmThreadsReplySchema, { active, everyMs: 5000 });
  const threads = team.loaded.state === 'ok' ? team.loaded.data.threads : [];
  const [dmAgent, setDmAgent] = useState<string | null>(null);
  const [filter, setFilter] = useState<InboxFilter>('all');
  const [openId, setOpenId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const now = Date.now();

  useEffect(() => {
    if (loaded.state === 'ok') keepInboxCount(loaded.data.items);
  }, [loaded]);
  useEffect(() => {
    if (team.loaded.state === 'ok') teamWaiting = teamUnread(team.loaded.data.threads);
  }, [team.loaded]);

  // A notification's click (views/focus.ts): the item opens, marked, with its action focused. Answered from a read
  // made after the click, so an item newer than the page's last read is not taken for gone
  const { request, done } = useFocusRequest('inbox');
  const [gone, setGone] = useState(false);
  const [marked, setMarked] = useState<{ id: string; act: boolean } | null>(null);
  const before = useRef<unknown>(null);
  useEffect(() => {
    if (!request) return;
    before.current = loaded;
    reload();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [request?.seq]);
  useEffect(() => {
    if (!request || loaded === before.current || loaded.state === 'loading') return;
    if (loaded.state === 'error') return done();
    const outcome = focusOutcome(loaded.data.items, request.id);
    setDmAgent(null);
    setGone(outcome.kind === 'gone');
    setFilter(outcome.kind === 'item' ? 'all' : 'unread');
    setOpenId(outcome.kind === 'item' ? outcome.item.id : null);
    const fromClick = request.source === 'click';
    setMarked(outcome.kind === 'item' ? { id: outcome.item.id, act: fromClick } : null);
    if (fromClick && outcome.kind === 'item' && outcome.item.status === 'unread') void set(outcome.item.id, 'read');
    done();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [request, loaded]);

  const set = async (id: string, status: 'unread' | 'read' | 'done') => {
    setError(null);
    try {
      await callView(DESKTOP_WORK_ROUTES.inboxSet, { id, status }, setReply);
    } catch (failure) {
      setError((failure as Error).message);
    }
    reload();
  };

  const readAll = async () => {
    setError(null);
    try {
      await callView(DESKTOP_WORK_ROUTES.inboxReadAll, {}, desktopInboxReadAllReplySchema);
    } catch (failure) {
      setError((failure as Error).message);
    }
    reload();
  };

  // An agent's DM opens in the Inbox's place (after every hook above, which run on each draw)
  if (dmAgent) {
    return (
      <Page>
        <AgentDm
          agentId={dmAgent}
          onBack={() => {
            setDmAgent(null);
            team.reload();
          }}
        />
      </Page>
    );
  }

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
                marked={marked?.id === open.id ? (marked.act ? 'act' : 'show') : null}
                onBack={() => {
                  setOpenId(null);
                  setMarked(null);
                }}
                onSet={status => void set(open.id, status)}
                onOpenChat={openChat && open.chatId ? () => openChat(open.chatId!) : undefined}
                onOpenPlace={open.place && KNOWN_PLACES.has(open.place) ? () => go(open.place!) : undefined}
              />
            );
          }
          const shown = filterInbox(data.items, filter);
          return (
            <>
              <header className="work-head">
                <h1>Inbox</h1>
                <p className="muted">
                  {data.unread > 0 ? `${data.unread} unread.` : 'Nothing waiting right now.'}
                  {data.unread > 1 ? (
                    <>
                      {' '}
                      <button type="button" className="link" onClick={() => void readAll()}>
                        Mark all read
                      </button>
                    </>
                  ) : null}
                </p>
              </header>
              {gone ? (
                <div className="note note-wide" role="status">
                  That item is not in the Inbox any more: it was answered, done or cleared. Here is what is still
                  unread.
                </div>
              ) : null}
              {note ? <div className="note note-wide">{note}</div> : null}
              {error ? <div className="note note-error note-wide">{error}</div> : null}
              <TeamList threads={threads} now={now} onOpen={setDmAgent} />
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
                    onClick={() => {
                      setFilter(value);
                      setGone(false);
                    }}>
                    {label}
                  </button>
                ))}
              </div>
              {shown.length === 0 ? (
                <Empty icon={Inbox} title="All clear">
                  When Ava or one of her helpers needs you, it waits here: messages, approvals, results and alerts.
                </Empty>
              ) : (
                <ul className="work-list" aria-label="Inbox">
                  {shown.map(item => (
                    <li key={item.id}>
                      <button
                        type="button"
                        className={item.status === 'unread' ? 'work-item work-unread' : 'work-item'}
                        onClick={() => {
                          // A request waiting in a chat is answered there (#434)
                          if (answeredInChat(item) && openChat && item.chatId) return openChat(item.chatId);
                          setOpenId(item.id);
                          if (item.status === 'unread' && !answeredInChat(item)) void set(item.id, 'read');
                        }}>
                        <span className={`work-dot ${tone(item)}`} aria-hidden />
                        <span className="work-words">
                          <span className="work-title">{item.title}</span>
                          <span className="work-meta muted">
                            {sourceLabel(item.from)} · {ago(item.updatedAt, now)}
                          </span>
                        </span>
                        {waitsForAnswer(item) ? <span className="chip chip-hold">Approval</span> : null}
                        {answeredInChat(item) ? <span className="chip chip-hold">In the chat</span> : null}
                        {item.kind === 'need' && item.status !== 'done' ? (
                          <span className="chip chip-hold">Needs you</span>
                        ) : null}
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

// The pages an Inbox item may open: only ones known here, whatever the item says (#12)
const KNOWN_PLACES = new Set(['connections']);
// The button for an item whose fix is a page of the app (#12)
const placeLabel = (place: string | undefined) => (place === 'connections' ? 'Open Connections' : 'Open');

// Ava's request waiting in a chat (#434): it closes when he answers it there
const answeredInChat = (item: DesktopInboxItem) => item.kind === 'request';

function tone(item: DesktopInboxItem): string {
  if (waitsForAnswer(item) || answeredInChat(item) || item.kind === 'need') return 'work-dot-hold';
  if (item.priority === 'high') return 'work-dot-high';
  return '';
}

function InboxDetail({
  item,
  now,
  error,
  marked,
  onBack,
  onSet,
  onOpenChat,
  onOpenPlace,
}: {
  item: DesktopInboxItem;
  now: number;
  error: string | null;
  // Opened from a notification ('act': its action focused so Return does it) or an ava:// link ('show': only marked)
  marked: 'act' | 'show' | null;
  onBack: () => void;
  onSet: (status: 'unread' | 'done') => void;
  // Where it came up (#434)
  onOpenChat?: () => void;
  // The page that fixes it, e.g. Connections for a connection that stopped working (#12)
  onOpenPlace?: () => void;
}) {
  const action = useRef<HTMLButtonElement | null>(null);
  const answer = useRef<HTMLDivElement | null>(null);
  const heading = useRef<HTMLHeadingElement | null>(null);
  useEffect(() => {
    if (!marked) return;
    const target = marked === 'act' ? (action.current ?? answer.current) : heading.current;
    target?.scrollIntoView({ block: 'center' });
    target?.focus();
  }, [marked, item.id]);
  return (
    <article className={marked ? 'work-detail work-marked' : 'work-detail'} data-item-id={item.id}>
      <button type="button" className="ghost" onClick={onBack}>
        <Icon icon={ArrowLeft} size={14} />
        Back
      </button>
      <h1 ref={heading} tabIndex={-1}>
        {item.title}
      </h1>
      <p className="muted">
        {sourceLabel(item.from)} · {ago(item.updatedAt, now)}
        {item.priority === 'high' ? ' · High priority' : ''}
        {item.pending ? ` · ${PENDING}` : ''}
      </p>
      {error ? <div className="note note-error note-wide">{error}</div> : null}
      {/* From outside: shown as text, never as markup */}
      {item.body ? <p className="work-body">{item.body}</p> : null}
      {answeredInChat(item) ? (
        <div className="actions">
          {onOpenChat ? (
            <button type="button" className="primary" ref={action} onClick={onOpenChat}>
              Open the chat
            </button>
          ) : null}
        </div>
      ) : waitsForAnswer(item) ? (
        <div className="note note-hold note-wide" ref={answer} tabIndex={-1}>
          This waits for your answer. Approve or Decline it in the browser’s Inbox, where Ava checks what it would do.
        </div>
      ) : (
        <div className="actions">
          {onOpenPlace ? (
            <button type="button" className="primary" ref={action} onClick={onOpenPlace}>
              {placeLabel(item.place)}
            </button>
          ) : null}
          {item.status !== 'done' ? (
            <button
              type="button"
              className={onOpenPlace ? 'ghost' : 'primary'}
              ref={onOpenPlace ? undefined : action}
              onClick={() => onSet('done')}>
              Mark done
            </button>
          ) : null}
          <button type="button" className="ghost" onClick={() => onSet('unread')}>
            Mark unread
          </button>
          {onOpenChat ? (
            <button type="button" className="ghost" onClick={onOpenChat}>
              Open the chat
            </button>
          ) : null}
        </div>
      )}
    </article>
  );
}

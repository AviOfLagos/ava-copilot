import {
  DESKTOP_CALENDAR_ROUTES,
  DESKTOP_INTERACTIONS_ROUTES,
  DESKTOP_TODAY_ROUTES,
  DESKTOP_WORK_ROUTES,
  desktopCalendarTodayReplySchema,
  desktopInboxViewReplySchema,
  desktopTasksReplySchema,
  desktopTodayReplySchema,
  interactionsWaitingReplySchema,
} from '@protocol';
import { ArrowUp, Clock, Hand, Sparkles, Video } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { greeting, STARTERS } from '../../chat/starters';
import { GENERAL, shownWorkspace } from '../../chat/chat-workspace';
import { useRailWorkspaces } from '../../shell/useRailWorkspaces';
import { Icon } from '../../icons';
import type { ViewProps } from '../registry';
import { useView } from '../ui';
import { busyTasks, dayBounds, eventTime, todayRows, waitingLine, waitingRows } from './home-text';
import type { WaitingRow } from './home-text';
import './home.css';

/**
 * Home (direction B, docs: desktop/design/samples/b, #417): a question box, and under it what waits for his click
 * first, the day so far, and what Ava is working on. Nothing is answered here: a waiting item opens where it waits.
 */
export function HomeView({ active, go, ask, startChat, openChat, model, workspace = null }: ViewProps) {
  const records = useView(DESKTOP_INTERACTIONS_ROUTES.waiting, interactionsWaitingReplySchema, {
    active,
    everyMs: 5000,
  });
  const inbox = useView(DESKTOP_WORK_ROUTES.inboxList, desktopInboxViewReplySchema, { active, everyMs: 10_000 });
  const tasks = useView(DESKTOP_WORK_ROUTES.tasksList, desktopTasksReplySchema, { active, everyMs: 15_000 });
  const today = useView(DESKTOP_TODAY_ROUTES.read, desktopTodayReplySchema, { active, everyMs: 30_000 });
  // His day, from midnight to midnight: the minute is read again each minute, so a new day reads a new list
  const [minute, setMinute] = useState(() => Math.floor(Date.now() / 60_000));
  useEffect(() => {
    if (!active) return;
    const timer = setInterval(() => setMinute(Math.floor(Date.now() / 60_000)), 60_000);
    return () => clearInterval(timer);
  }, [active]);
  const bounds = dayBounds(minute * 60_000);
  const calendar = useView(DESKTOP_CALENDAR_ROUTES.today, desktopCalendarTodayReplySchema, {
    active,
    everyMs: 60_000,
    body: bounds,
  });
  const [words, setWords] = useState('');
  const [chosen, setChosen] = useState<string | null>(null);
  // Where the new chat is filed (#418): the workspace chosen in the rail until he picks another here ('' is General)
  const places = useRailWorkspaces(workspace).items;
  const [place, setPlace] = useState<string | null>(null);
  const placeShown = shownWorkspace(place ?? workspace, places);
  const box = useRef<HTMLTextAreaElement>(null);

  // An older Ava Brain without the waiting route still shows the Inbox's approvals
  const kept = records.loaded.state === 'ok' ? records.loaded.data : null;
  const waiting = waitingRows(
    kept?.items ?? null,
    kept?.total ?? 0,
    inbox.loaded.state === 'ok' ? inbox.loaded.data.items : [],
  );
  const known = records.loaded.state === 'ok' || inbox.loaded.state === 'ok';
  const busy = tasks.loaded.state === 'ok' ? busyTasks(tasks.loaded.data.tasks) : [];
  const day = today.loaded.state === 'ok' ? todayRows(today.loaded.data) : [];
  const events =
    calendar.loaded.state === 'ok' && calendar.loaded.data.access === 'granted' ? calendar.loaded.data : null;

  const submit = () => {
    const text = words.trim();
    if (!text) return;
    setWords('');
    if (startChat) startChat(text, chosen, places.length ? placeShown || null : undefined);
    else ask(text);
  };
  const openRow = (row: WaitingRow) => {
    if ('chatId' in row.opens) {
      if (openChat) openChat(row.opens.chatId);
      else go('chat');
    } else go('inbox');
  };
  const fill = (text: string) => {
    setWords(text);
    requestAnimationFrame(() => {
      box.current?.focus();
      box.current?.setSelectionRange(text.length, text.length);
    });
  };

  return (
    <div className="home">
      <div className="home-inner">
        <h1 className="home-hello">{greeting(new Date().getHours())}</h1>
        <p className="home-sub">{known ? waitingLine(waiting.total) : ' '}</p>
        <form
          className="home-box"
          onSubmit={event => {
            event.preventDefault();
            submit();
          }}>
          <textarea
            ref={box}
            value={words}
            rows={2}
            aria-label="What should Ava do?"
            placeholder="What should Ava do?"
            onChange={event => setWords(event.target.value)}
            onKeyDown={event => {
              if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
                event.preventDefault();
                submit();
              }
            }}
          />
          <div className="home-box-bar">
            {model && startChat ? (
              <select
                className="home-chip"
                aria-label="Model for the new chat"
                value={chosen ?? ''}
                onChange={event => setChosen(event.target.value || null)}>
                <option value="">{model.name}</option>
                {model.choices.map(choice => (
                  <option key={choice.id} value={choice.id}>
                    {choice.label}
                  </option>
                ))}
              </select>
            ) : null}
            {places.length && startChat ? (
              <select
                className="home-chip"
                aria-label="Workspace for the new chat"
                title="The new chat is filed here"
                value={placeShown}
                onChange={event => setPlace(event.target.value)}>
                {places.map(item => (
                  <option key={item.id} value={item.id}>
                    {item.name}
                  </option>
                ))}
                <option value="">{GENERAL}</option>
              </select>
            ) : null}
            <span className="home-hint">Enter to send · a new chat starts</span>
            <button type="submit" className="primary home-send" aria-label="Send" disabled={!words.trim()}>
              <Icon icon={ArrowUp} size={16} />
            </button>
          </div>
        </form>
        <ul className="home-starters" aria-label="Ideas to start with">
          {STARTERS.map(starter => (
            <li key={starter.title}>
              <button type="button" className="home-starter" onClick={() => fill(starter.words)}>
                {starter.title}
              </button>
            </li>
          ))}
        </ul>

        <div className="home-cards">
          <section
            className="home-card home-wait"
            data-empty={waiting.total === 0 || undefined}
            aria-label="Waiting for you">
            <h2>
              <Icon icon={Hand} size={13} />
              Waiting for you{waiting.total ? ` · ${waiting.total}` : ''}
            </h2>
            {waiting.shown.length ? (
              <ul>
                {waiting.shown.map(row => (
                  <li key={row.key}>
                    <button type="button" className="home-row" onClick={() => openRow(row)}>
                      <span className="home-dot home-dot-hold" aria-hidden />
                      <span className="home-row-text">
                        {row.title}
                        <small>{row.where}</small>
                      </span>
                      <span className="home-go">Open</span>
                    </button>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="home-empty">
                {records.loaded.state === 'error' && inbox.loaded.state === 'error'
                  ? 'Ava Brain could not be read.'
                  : 'Nothing waits for your click.'}
              </p>
            )}
            {waiting.total > waiting.shown.length ? (
              <p className="home-empty">{waiting.total - waiting.shown.length} more, each in its chat.</p>
            ) : null}
            {waiting.inboxOnly ? (
              <button type="button" className="ghost small" onClick={() => go('inbox')}>
                Approvals in the Inbox ({waiting.inboxOnly})
              </button>
            ) : null}
          </section>

          <section className="home-card" aria-label="Today">
            <h2>
              <Icon icon={Clock} size={13} />
              Today
            </h2>
            {events ? (
              events.events.length ? (
                <ul className="home-events">
                  {events.events.map((event, index) => (
                    <li key={`${index}:${event.start}`}>
                      <span className="home-event-title">
                        {event.title || 'Busy'}
                        {event.call ? <Icon icon={Video} size={12} aria-label="Has a call link" /> : null}
                      </span>
                      <span className="home-event-time">{eventTime(event, Date.now())}</span>
                    </li>
                  ))}
                  {events.more ? <li className="home-empty">{events.more} more today</li> : null}
                </ul>
              ) : (
                <p className="home-empty">Nothing else on your calendar today.</p>
              )
            ) : calendar.loaded.state === 'ok' ? (
              <p className="home-empty">Allow Calendar in Settings to see your day here.</p>
            ) : null}
            {day.length ? (
              <dl className="home-day">
                {day.map(row => (
                  <div key={row.label}>
                    <dt>{row.label}</dt>
                    <dd>{row.value}</dd>
                  </div>
                ))}
              </dl>
            ) : events ? null : (
              <p className="home-empty">A quiet day so far.</p>
            )}
            <button type="button" className="ghost small" onClick={() => go('today')}>
              Open Today
            </button>
          </section>

          <section className="home-card" aria-label="Ava is on it">
            <h2>
              <Icon icon={Sparkles} size={13} />
              Ava is on it
            </h2>
            {busy.length ? (
              <ul>
                {busy.map(task => (
                  <li key={task.id}>
                    <button type="button" className="home-row" onClick={() => go('tasks')}>
                      <span className="home-dot home-dot-run" aria-hidden />
                      <span className="home-row-text">{task.title}</span>
                    </button>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="home-empty">Nothing running right now.</p>
            )}
          </section>
        </div>
      </div>
    </div>
  );
}

import {
  DESKTOP_TODAY_ROUTES,
  DESKTOP_WORK_ROUTES,
  desktopInboxViewReplySchema,
  desktopTasksReplySchema,
  desktopTodayReplySchema,
} from '@protocol';
import { ArrowUp, Clock, Hand, Sparkles } from 'lucide-react';
import { useRef, useState } from 'react';
import { greeting, STARTERS } from '../../chat/starters';
import { Icon } from '../../icons';
import type { ViewProps } from '../registry';
import { useView } from '../ui';
import { busyTasks, todayRows, waitingItems, waitingLine } from './home-text';
import './home.css';

/**
 * Home (direction B, docs: desktop/design/samples/b, #417): a question box, and under it what waits for his click
 * first, the day so far, and what Ava is working on. Nothing is answered here: a waiting item opens where it waits.
 */
export function HomeView({ active, go, ask, startChat }: ViewProps) {
  const inbox = useView(DESKTOP_WORK_ROUTES.inboxList, desktopInboxViewReplySchema, { active, everyMs: 10_000 });
  const tasks = useView(DESKTOP_WORK_ROUTES.tasksList, desktopTasksReplySchema, { active, everyMs: 15_000 });
  const today = useView(DESKTOP_TODAY_ROUTES.read, desktopTodayReplySchema, { active, everyMs: 30_000 });
  const [words, setWords] = useState('');
  const box = useRef<HTMLTextAreaElement>(null);

  const waiting = inbox.loaded.state === 'ok' ? waitingItems(inbox.loaded.data.items) : { shown: [], total: 0 };
  const busy = tasks.loaded.state === 'ok' ? busyTasks(tasks.loaded.data.tasks) : [];
  const day = today.loaded.state === 'ok' ? todayRows(today.loaded.data) : [];

  const submit = () => {
    const text = words.trim();
    if (!text) return;
    setWords('');
    (startChat ?? ask)(text);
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
        <p className="home-sub">{inbox.loaded.state === 'ok' ? waitingLine(waiting.total) : ' '}</p>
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
                {waiting.shown.map(item => (
                  <li key={item.id}>
                    <button type="button" className="home-row" onClick={() => go('inbox')}>
                      <span className="home-dot home-dot-hold" aria-hidden />
                      <span className="home-row-text">{item.title}</span>
                      <span className="home-go">Review</span>
                    </button>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="home-empty">
                {inbox.loaded.state === 'error' ? 'Ava Brain could not be read.' : 'Nothing waits for your click.'}
              </p>
            )}
            {waiting.total > waiting.shown.length ? (
              <button type="button" className="ghost small" onClick={() => go('inbox')}>
                {waiting.total - waiting.shown.length} more in Inbox
              </button>
            ) : null}
          </section>

          <section className="home-card" aria-label="Today so far">
            <h2>
              <Icon icon={Clock} size={13} />
              Today so far
            </h2>
            {day.length ? (
              <dl className="home-day">
                {day.map(row => (
                  <div key={row.label}>
                    <dt>{row.label}</dt>
                    <dd>{row.value}</dd>
                  </div>
                ))}
              </dl>
            ) : (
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

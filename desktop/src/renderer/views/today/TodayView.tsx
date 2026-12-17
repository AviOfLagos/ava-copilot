import { DESKTOP_TODAY_ROUTES, desktopTodayReplySchema } from '@protocol';
import type { DesktopTodayReply } from '@protocol';
import { useEffect, useState } from 'react';
import type { ViewProps } from '../registry';
import { Page, Row, Section, Status, useView } from '../ui';
import { asksLine, callsLine, dayStartOf, doneLabel, modelLine, runsLine, toolWords, waitingLine } from './today-text';
import './today.css';

/**
 * Today, as the extension's Today page (docs/desktop-parity.md): the day in numbers Ava Brain has. What happened in
 * the browser (its steps on sites, what it held for a click) stays on the extension's own Today.
 */
export function TodayView({ active, go, openChat }: ViewProps) {
  // The day turns over at midnight while the window stays open
  const [dayStart, setDayStart] = useState(() => dayStartOf(Date.now()));
  useEffect(() => {
    const timer = setInterval(() => setDayStart(dayStartOf(Date.now())), 60_000);
    return () => clearInterval(timer);
  }, []);
  const { loaded } = useView(DESKTOP_TODAY_ROUTES.read, desktopTodayReplySchema, {
    body: { dayStart },
    active,
    everyMs: 30_000,
  });
  const date = new Date(dayStart).toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long' });
  return (
    <Page>
      <header className="page-head">
        <p className="page-eyebrow">{date}</p>
        <h1>Today</h1>
        <p className="page-lead">What you asked, what Ava did, and what waits for you.</p>
      </header>
      <Status loaded={loaded}>{today => <Day today={today} go={go} openChat={openChat} />}</Status>
    </Page>
  );
}

function Day({
  today,
  go,
  openChat,
}: {
  today: DesktopTodayReply;
  go: (id: string) => void;
  openChat?: (chatId: string) => void;
}) {
  const waiting = waitingLine(today.waiting);
  const model = modelLine(today.model);
  return (
    <>
      {model ? (
        <div className="note note-error today-waiting" role="alert">
          <span>{model}</span>
          <span className="today-actions">
            <button type="button" className="ghost" onClick={() => go('models')}>
              Open Models
            </button>
          </span>
        </div>
      ) : null}
      {waiting ? (
        <div className="note note-hold today-waiting">
          <span>{waiting}</span>
          <span className="today-actions">
            {today.waiting.approvals ? (
              <button type="button" className="ghost" onClick={() => go('inbox')}>
                Open the Inbox
              </button>
            ) : null}
            {today.waiting.tasks ? (
              <button type="button" className="ghost" onClick={() => go('tasks')}>
                Open Tasks
              </button>
            ) : null}
          </span>
        </div>
      ) : null}
      <Section title="What Ava did" hint="Each thing you asked her to do today, and where it stands.">
        {today.done.length ? (
          <ul className="today-done" aria-label="What Ava did today">
            {today.done.map(item => (
              <li key={`${item.at}-${item.title}`} className="today-done-item">
                <span className={item.status === 'done' ? 'chip' : 'chip chip-hold'}>{doneLabel(item.status)}</span>
                {openChat && item.chatId ? (
                  <button type="button" className="link" onClick={() => openChat(item.chatId!)}>
                    {item.title}
                  </button>
                ) : (
                  <span>{item.title}</span>
                )}
                <span className="muted">
                  {new Date(item.at).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}
                </span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="muted">Nothing yet today. What you ask Ava to do shows here.</p>
        )}
      </Section>
      <Section title="The day, hour by hour" hint="Each mark is an hour: what you asked, Ava’s steps, and calls.">
        <Strip hours={today.hours} />
      </Section>
      <div className="stat-tiles">
        <div className="stat-tile">
          <span className="stat-number">{today.steps}</span>
          <span className="stat-label">Steps Ava took for you</span>
          <span className="stat-hint">Searches, files, messages and other tools, in the app and on WhatsApp</span>
        </div>
        <div className="stat-tile">
          <span className="stat-number">{today.asks.app + today.asks.whatsapp}</span>
          <span className="stat-label">You asked</span>
          <span className="stat-hint">{asksLine(today.asks)}</span>
        </div>
      </div>
      <Section title="In numbers">
        <Row label="Ava’s tasks" hint={runsLine(today.runs)} />
        <Row label="Calls" hint={callsLine(today.calls, today.callMinutes)} />
      </Section>
      {today.tools.length ? (
        <Section title="What Ava used most">
          {today.tools.map(tool => (
            <div key={tool.name} className="today-tool">
              <span>{toolWords(tool.name)}</span>
              <span className="today-bar" aria-hidden="true">
                <span style={{ width: `${Math.round(tool.share * 100)}%` }} />
              </span>
              <span className="muted">{Math.round(tool.share * 100)}%</span>
            </div>
          ))}
        </Section>
      ) : null}
    </>
  );
}

function Strip({ hours }: { hours: DesktopTodayReply['hours'] }) {
  const most = Math.max(1, ...hours.map(hour => hour.asks + hour.steps));
  const now = new Date().getHours();
  return (
    <div className="today-day">
      <div className="today-strip" role="img" aria-label="Activity by hour">
        {hours.map((hour, index) => (
          <span
            key={index}
            className={`today-hour${hour.call ? ' today-call' : ''}${index === now ? ' today-now' : ''}`}
            title={`${String(index).padStart(2, '0')}:00 · ${hour.asks} asked · ${hour.steps} steps${hour.call ? ' · call' : ''}`}>
            {/* An hour with nothing in it stays empty: a line would read as activity */}
            {hour.asks + hour.steps ? (
              <span style={{ height: `${Math.max(6, Math.round(((hour.asks + hour.steps) / most) * 100))}%` }} />
            ) : null}
          </span>
        ))}
      </div>
      <div className="today-clock" aria-hidden="true">
        <span>Midnight</span>
        <span>6 am</span>
        <span>Noon</span>
        <span>6 pm</span>
      </div>
    </div>
  );
}

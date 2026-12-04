import { DESKTOP_TODAY_ROUTES, desktopTodayReplySchema } from '@protocol';
import type { DesktopTodayReply } from '@protocol';
import { useEffect, useState } from 'react';
import type { ViewProps } from '../registry';
import { Page, Row, Section, Status, useView } from '../ui';
import { asksLine, callsLine, dayStartOf, runsLine, toolWords, waitingLine } from './today-text';
import './today.css';

/**
 * Today, as the extension's Today page (docs/desktop-parity.md): the day in numbers Ava Brain has. What happened in
 * the browser (its steps on sites, what it held for a click) stays on the extension's own Today.
 */
export function TodayView({ active, go }: ViewProps) {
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
      <div className="today-head">
        <h1>Today</h1>
        <span className="muted">{date}</span>
      </div>
      <Status loaded={loaded}>{today => <Day today={today} go={go} />}</Status>
    </Page>
  );
}

function Day({ today, go }: { today: DesktopTodayReply; go: (id: string) => void }) {
  const waiting = waitingLine(today.waiting);
  return (
    <>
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
      <Section title="The day, hour by hour" hint="Each mark is an hour: what you asked, Ava’s steps, and calls.">
        <Strip hours={today.hours} />
      </Section>
      <Section title="In numbers">
        <Row
          label="Steps Ava took for you"
          hint="Searches, files, messages and other tools, in the app and on WhatsApp">
          <span className="today-big">{today.steps}</span>
        </Row>
        <Row label="You asked" hint={asksLine(today.asks)}>
          <span className="today-big">{today.asks.app + today.asks.whatsapp}</span>
        </Row>
        <Row label="Ava’s tasks" hint={runsLine(today.runs)} />
        <Row label="Calls" hint={callsLine(today.calls, today.callMinutes)} />
        <Row label="Cost" hint="Not counted in the app yet. The extension’s Today shows what the browser spent." />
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
  return (
    <div className="today-strip" role="img" aria-label="Activity by hour">
      {hours.map((hour, index) => (
        <span
          key={index}
          className={`today-hour${hour.call ? ' today-call' : ''}`}
          title={`${String(index).padStart(2, '0')}:00 · ${hour.asks} asked · ${hour.steps} steps${hour.call ? ' · call' : ''}`}>
          {/* An hour with nothing in it stays empty: a line would read as activity */}
          {hour.asks + hour.steps ? (
            <span style={{ height: `${Math.max(6, Math.round(((hour.asks + hour.steps) / most) * 100))}%` }} />
          ) : null}
        </span>
      ))}
    </div>
  );
}

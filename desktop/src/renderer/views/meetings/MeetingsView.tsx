import { ArrowLeft, Video } from 'lucide-react';
import { DESKTOP_MEETINGS_ROUTES, desktopMeetingItemReplySchema, desktopMeetingsListReplySchema } from '@protocol';
import type { BrainMeeting, DesktopMeetingEntry } from '@protocol';
import { useEffect, useState } from 'react';
import type { ViewProps } from '../registry';
import { Empty, Page, Status, useView } from '../ui';
import '../inbox/work.css';
import '../knowledge/knowledge.css';
import './meetings.css';
import {
  askWords,
  byDay,
  dayLabel,
  hasNoNotes,
  meetingMeta,
  meetingTitle,
  meetingsFreshness,
  statusLine,
  taskStatusLabel,
  transcriptCut,
} from './meetings-text';
import { Icon } from '../../icons';

type Tab = 'summary' | 'transcript' | 'ask';

/** Waits a moment after the last key before searching. */
function useSettled(value: string, ms = 250): string {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(value.trim()), ms);
    return () => clearTimeout(timer);
  }, [value, ms]);
  return settled;
}

/**
 * His meeting notes in the Ava window, as the extension's Meetings (docs/desktop-port.md §3, wave 2): the list by
 * day, search, and one meeting open with its summary, tasks, follow-ups and transcript. Read only: notes are taken in
 * the browser, so nothing here records, joins a call or changes a meeting.
 */
export function MeetingsView({ active, ask }: ViewProps) {
  const [typed, setTyped] = useState('');
  const query = useSettled(typed);
  const [openId, setOpenId] = useState<string | null>(null);
  // The list is not read while one meeting is open
  const { loaded } = useView(DESKTOP_MEETINGS_ROUTES.list, desktopMeetingsListReplySchema, {
    active: active && !openId,
    everyMs: 30_000,
    body: { query },
  });
  if (openId) {
    return (
      <Page>
        <MeetingDetail id={openId} onBack={() => setOpenId(null)} ask={ask} />
      </Page>
    );
  }
  const now = Date.now();
  return (
    <Page>
      <header className="work-head">
        <h1>Meetings</h1>
        <p className="muted">
          Notes from your calls. They are taken in the browser: on a call, click the Ava icon in your browser and Take
          meeting notes. Each meeting shows here once it ends.
        </p>
      </header>
      <input
        type="search"
        className="work-search"
        placeholder="Search your meetings"
        aria-label="Search your meetings"
        value={typed}
        onChange={event => setTyped(event.target.value)}
      />
      <Status loaded={loaded}>
        {data => {
          const note = meetingsFreshness(data);
          return (
            <>
              {note ? <div className="note note-wide">{note}</div> : null}
              {data.meetings.length === 0 ? (
                data.imported ? (
                  <Empty icon={Video} title={query ? `No meeting mentions “${query}”` : 'No meetings yet'}>
                    {query
                      ? 'Try another word from the call.'
                      : 'Join a call in your browser and click the Ava icon: she takes the notes, and they show up here when it ends.'}
                  </Empty>
                ) : null
              ) : (
                <>
                  {data.matched > data.meetings.length ? (
                    <p className="muted">
                      {data.meetings.length} of {data.matched}: search to narrow it.
                    </p>
                  ) : null}
                  <div className="meet-days">
                    {byDay(data.meetings, now).map(group => (
                      <section key={group.label} aria-label={group.label}>
                        <h2 className="meet-day">{group.label}</h2>
                        <ul className="work-list">
                          {group.meetings.map(meeting => (
                            <MeetingRow key={meeting.id} meeting={meeting} onOpen={() => setOpenId(meeting.id)} />
                          ))}
                        </ul>
                      </section>
                    ))}
                  </div>
                </>
              )}
            </>
          );
        }}
      </Status>
    </Page>
  );
}

function MeetingRow({ meeting, onOpen }: { meeting: DesktopMeetingEntry; onOpen: () => void }) {
  const empty = hasNoNotes(meeting);
  return (
    <li>
      <button type="button" className={empty ? 'work-item muted' : 'work-item'} onClick={onOpen}>
        <span className="work-words">
          <span className="work-title">{meetingTitle(meeting)}</span>
          <span className="work-meta muted">{meetingMeta(meeting)}</span>
          {meeting.snippet && !empty ? <span className="work-meta muted work-clip">{meeting.snippet}</span> : null}
        </span>
        {empty ? <span className="chip">No notes</span> : null}
        {meeting.actions ? (
          <span className="chip">
            {meeting.actions} {meeting.actions === 1 ? 'task' : 'tasks'}
          </span>
        ) : null}
      </button>
    </li>
  );
}

function MeetingDetail({ id, onBack, ask }: { id: string; onBack: () => void; ask: (words: string) => void }) {
  const [tab, setTab] = useState<Tab>('summary');
  const { loaded } = useView(DESKTOP_MEETINGS_ROUTES.item, desktopMeetingItemReplySchema, { body: { id } });
  return (
    <article className="work-detail">
      <button type="button" className="ghost" onClick={onBack}>
        <Icon icon={ArrowLeft} size={14} />
        Meetings
      </button>
      <Status loaded={loaded}>
        {({ meeting }) => (
          <>
            <h1>{meetingTitle(meeting)}</h1>
            <p className="muted">
              {dayLabel(meeting.startedAt, Date.now())} · {meetingMeta(meeting)}
            </p>
            <p className="muted">{statusLine(meeting)}</p>
            <div className="chips work-filters" role="tablist" aria-label="Meeting sections">
              {(
                [
                  ['summary', 'Summary'],
                  ['transcript', 'Transcript'],
                  ['ask', 'Ask'],
                ] as const
              ).map(([value, label]) => (
                <button
                  key={value}
                  type="button"
                  role="tab"
                  aria-selected={tab === value}
                  className={tab === value ? 'chip chip-on' : 'chip'}
                  onClick={() => setTab(value)}>
                  {label}
                </button>
              ))}
            </div>
            {tab === 'summary' ? <Summary meeting={meeting} /> : null}
            {tab === 'transcript' ? <Transcript meeting={meeting} /> : null}
            {tab === 'ask' ? <AskMeeting meeting={meeting} ask={ask} /> : null}
          </>
        )}
      </Status>
    </article>
  );
}

/** A heading and its lines; "None" when there are none, as the extension's note does. */
function Part({ title, items }: { title: string; items: readonly string[] }) {
  return (
    <section className="meet-part">
      <h2>{title}</h2>
      {items.length ? (
        <ul>
          {items.map((item, index) => (
            <li key={index}>{item}</li>
          ))}
        </ul>
      ) : (
        <p className="muted">None</p>
      )}
    </section>
  );
}

// Words from the call (said by people on it, or written by a model from them): shown as text, never as markup
function Summary({ meeting }: { meeting: BrainMeeting }) {
  const hasNote = meeting.tldr.length > 0 || meeting.decisions.length > 0 || meeting.actions.length > 0;
  if (!hasNote) {
    return (
      <section className="meet-part">
        <h2>So far</h2>
        <p className="work-body">{meeting.summary || 'No summary was written for this meeting.'}</p>
      </section>
    );
  }
  return (
    <>
      {meeting.topic ? <p className="muted">About: {meeting.topic}</p> : null}
      <Part title="TL;DR" items={meeting.tldr} />
      <Part title="Decisions" items={meeting.decisions} />
      <section className="meet-part">
        <h2>Action items</h2>
        {meeting.actions.length ? (
          <ul>
            {meeting.actions.map((action, index) => {
              const status = taskStatusLabel(action.status);
              return (
                <li key={index} className={action.status === 'done' ? 'work-crossed' : undefined}>
                  <strong>{action.owner}</strong>: {action.task}
                  {action.due ? <span className="muted"> · due {action.due}</span> : null}
                  {status ? <span className="muted"> · {status}</span> : null}
                </li>
              );
            })}
          </ul>
        ) : (
          <p className="muted">None</p>
        )}
      </section>
      {meeting.callTasks.length ? (
        <section className="meet-part">
          <h2>Tasks said on the call</h2>
          <ul>
            {meeting.callTasks.map((task, index) => {
              const status = taskStatusLabel(task.status);
              return (
                <li key={index} className={task.status === 'done' ? 'work-crossed' : undefined}>
                  {task.owner ? <strong>{task.owner}: </strong> : null}
                  {task.said}
                  {status ? <span className="muted"> · {status}</span> : null}
                </li>
              );
            })}
          </ul>
        </section>
      ) : null}
      {meeting.followUps.length ? (
        <section className="meet-part">
          <h2>Follow-ups</h2>
          {meeting.followUps.map((update, index) => (
            <div key={index} className="meet-person">
              <strong>{update.name}</strong>
              {update.by ? <span className="muted"> · by {update.by}</span> : null}
              <ul>
                {update.did.map((line, n) => (
                  <li key={`did-${n}`}>Did: {line}</li>
                ))}
                {update.doing.map((line, n) => (
                  <li key={`doing-${n}`}>Doing now: {line}</li>
                ))}
                {update.next.map((line, n) => (
                  <li key={`next-${n}`}>Next: {line}</li>
                ))}
                {update.blockers.map((line, n) => (
                  <li key={`blocked-${n}`}>Blocked: {line}</li>
                ))}
              </ul>
            </div>
          ))}
        </section>
      ) : null}
      <Part title="Open questions" items={meeting.openQuestions} />
      {meeting.participants.length ? (
        <section className="meet-part">
          <h2>Who was there</h2>
          <p>{meeting.participants.join(', ')}</p>
        </section>
      ) : null}
    </>
  );
}

function Transcript({ meeting }: { meeting: BrainMeeting }) {
  const cut = transcriptCut(meeting);
  return (
    <>
      {meeting.source === 'captions' && meeting.transcript ? <p className="muted">From the meeting captions</p> : null}
      {cut ? <div className="note note-wide">{cut}</div> : null}
      {meeting.transcript ? (
        <p className="work-body meet-transcript" aria-label="Transcript">
          {meeting.transcript}
        </p>
      ) : (
        <p className="muted">No transcript.</p>
      )}
    </>
  );
}

function AskMeeting({ meeting, ask }: { meeting: BrainMeeting; ask: (words: string) => void }) {
  const [question, setQuestion] = useState('');
  return (
    <form
      className="work-ask meet-part"
      onSubmit={event => {
        event.preventDefault();
        if (question.trim()) ask(askWords(meeting, question, Date.now()));
      }}>
      <input
        type="search"
        className="work-search"
        placeholder="What did they decide about pricing?"
        aria-label="Ask about this meeting"
        value={question}
        onChange={event => setQuestion(event.target.value)}
      />
      <button type="submit" className="primary" disabled={!question.trim()}>
        Ask
      </button>
      <p className="muted">Ava answers in the chat, from the meeting notes in your knowledge base.</p>
    </form>
  );
}

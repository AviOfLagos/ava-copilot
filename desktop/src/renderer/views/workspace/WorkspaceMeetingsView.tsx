import { CalendarDays } from 'lucide-react';
import { DESKTOP_MEETINGS_ROUTES, desktopMeetingItemReplySchema, desktopMeetingsListReplySchema } from '@protocol';
import { useEffect, useState } from 'react';
import type { ViewProps } from '../registry';
import { Empty, Status, useView } from '../ui';
import { dayWords } from './sections-text';
import { MoveTo, WsPage, WsPane, useSettledSearch, useShownWorkspace } from './WsSection';

/** Meetings inside a workspace (#422): its meeting notes, newest first, and the note he opens. */
export function WorkspaceMeetingsView({ active, go, workspace: chosen = null }: ViewProps) {
  const shown = useShownWorkspace(active, chosen);
  const search = useSettledSearch();
  const [openId, setOpenId] = useState<string | null>(null);
  useEffect(() => setOpenId(null), [shown.id]);
  const meetings = useView(DESKTOP_MEETINGS_ROUTES.list, desktopMeetingsListReplySchema, {
    active: active && shown.id !== null,
    everyMs: 30_000,
    body: { query: search.query, workspace: shown.id },
  });
  const now = Date.now();
  return (
    <WsPage
      title="Meetings"
      current="ws-meetings"
      go={go}
      shown={shown}
      search={{ ...search, placeholder: 'Search the notes' }}
      pane={
        openId && shown.workspace ? (
          <MeetingPane
            key={openId}
            id={openId}
            active={active}
            here={shown.workspace.id}
            workspaces={shown.workspaces}
            onClose={() => setOpenId(null)}
            onMoved={() => {
              setOpenId(null);
              meetings.reload();
            }}
          />
        ) : null
      }>
      <Status loaded={meetings.loaded}>
        {data =>
          data.meetings.length === 0 ? (
            <Empty
              icon={CalendarDays}
              title={search.query ? `No note says “${search.query}”` : 'No meetings in this workspace yet'}>
              {data.imported
                ? 'Meetings recorded in this workspace, in your browser, show up here.'
                : 'Import your data into Ava Brain from Ava in your browser, and its meeting notes come with it.'}
            </Empty>
          ) : (
            <ul className="wsp-rows" aria-label="Meetings">
              {data.meetings.map(meeting => (
                <li key={meeting.id} className={meeting.id === openId ? 'wsp-on' : undefined}>
                  <button
                    type="button"
                    aria-expanded={meeting.id === openId}
                    onClick={() => setOpenId(meeting.id === openId ? null : meeting.id)}>
                    <span className="wsp-row-title">{meeting.title}</span>
                    <span className="muted wsp-row-meta">
                      {dayWords(meeting.startedAt, now)}
                      {meeting.actions ? ` · ${meeting.actions} to do` : ''}
                      {meeting.status === 'failed' ? ' · no note' : ''}
                    </span>
                    {meeting.snippet ? <span className="muted wsp-row-snippet">{meeting.snippet}</span> : null}
                  </button>
                </li>
              ))}
            </ul>
          )
        }
      </Status>
    </WsPage>
  );
}

function MeetingPane(props: {
  id: string;
  active: boolean;
  here: string;
  workspaces: readonly { id: string; name: string }[];
  onClose: () => void;
  onMoved: () => void;
}) {
  const { id, active, here, workspaces, onClose, onMoved } = props;
  const { loaded } = useView(DESKTOP_MEETINGS_ROUTES.item, desktopMeetingItemReplySchema, { active, body: { id } });
  const meeting = loaded.state === 'ok' ? loaded.data.meeting : null;
  return (
    <WsPane title={meeting?.title ?? 'Meeting'} onClose={onClose}>
      <Status loaded={loaded}>
        {({ meeting: note }) => (
          <>
            <p className="muted">
              {dayWords(note.startedAt, Date.now())} · {note.platform}
              {note.participants.length ? ` · ${note.participants.length} people` : ''}
            </p>
            {note.tldr.length ? (
              <>
                <h3>In short</h3>
                <ul className="wsp-bullets">
                  {note.tldr.map((line, index) => (
                    <li key={index}>{line}</li>
                  ))}
                </ul>
              </>
            ) : note.summary ? (
              <p className="wsp-text">{note.summary}</p>
            ) : null}
            {note.decisions.length ? (
              <>
                <h3>Decided</h3>
                <ul className="wsp-bullets">
                  {note.decisions.map((line, index) => (
                    <li key={index}>{line}</li>
                  ))}
                </ul>
              </>
            ) : null}
            {note.actions.length ? (
              <>
                <h3>To do</h3>
                {note.actions.map((action, index) => (
                  <div key={index} className="wsp-card">
                    {action.task}
                    <small>{action.owner}</small>
                  </div>
                ))}
              </>
            ) : null}
            <div className="wsp-actions">
              <MoveTo
                kind="meetings"
                id={note.id}
                title={note.title}
                here={here}
                workspaces={workspaces}
                onMoved={onMoved}
              />
            </div>
          </>
        )}
      </Status>
    </WsPane>
  );
}

import { Users, X } from 'lucide-react';
import {
  DESKTOP_KNOWLEDGE_ROUTES,
  DESKTOP_MEETINGS_ROUTES,
  DESKTOP_WORK_ROUTES,
  desktopMeetingsListReplySchema,
  desktopMemoryReplySchema,
  desktopPeopleReplySchema,
  desktopTasksReplySchema,
  desktopWorkMoveReplySchema,
} from '@protocol';
import type { DesktopMemoryNote, DesktopPerson, DesktopTask } from '@protocol';
import { useEffect, useMemo, useState } from 'react';
import { Icon } from '../../icons';
import { initials } from '../people/PeopleView';
import type { ViewProps } from '../registry';
import { Empty, Page, Status, callView, useView } from '../ui';
import { useWorkspaces } from '../workspaces/data';
import { shownWorkspace } from './place-text';
import {
  badgeHue,
  followUp,
  messageWords,
  openTasksFor,
  reachOn,
  rememberedAbout,
  roleOf,
  sinceWords,
} from './people-text';
import { WorkspaceTabs } from './WorkspaceTabs';
import './workspace.css';

/**
 * People inside a workspace (direction B, #421): a table of the people Ava Brain has in it (#429), and a pane for the
 * one he picks: their open tasks here, meetings that name them, what Ava remembers, "Message…" (a new chat: anything
 * she would send still waits for his OK) and a move to another workspace.
 */
export function WorkspacePeopleView({ active, go, ask, startChat, workspace: chosen = null }: ViewProps) {
  const { loaded: places } = useWorkspaces(active);
  const mirror = places.state === 'ok' ? places.data.mirror : null;
  const workspace = mirror ? shownWorkspace(mirror, chosen) : null;
  const id = workspace?.id ?? null;
  const [typed, setTyped] = useState('');
  const [query, setQuery] = useState('');
  const [openId, setOpenId] = useState<string | null>(null);
  useEffect(() => {
    const timer = setTimeout(() => setQuery(typed.trim()), 250);
    return () => clearTimeout(timer);
  }, [typed]);
  useEffect(() => setOpenId(null), [id]);
  const ready = active && id !== null;
  const people = useView(DESKTOP_WORK_ROUTES.peopleList, desktopPeopleReplySchema, {
    active: ready,
    everyMs: 30_000,
    body: { query, workspace: id },
  });
  const tasks = useView(DESKTOP_WORK_ROUTES.tasksList, desktopTasksReplySchema, {
    active: ready,
    everyMs: 30_000,
    body: { workspace: id },
  });
  const memory = useView(DESKTOP_KNOWLEDGE_ROUTES.memory, desktopMemoryReplySchema, { active: ready, everyMs: 60_000 });
  const taskList = tasks.loaded.state === 'ok' ? tasks.loaded.data.tasks : [];
  const notes = memory.loaded.state === 'ok' ? memory.loaded.data.notes : [];
  const now = Date.now();

  if (places.state === 'error' && !mirror) {
    // Without the workspaces there is no "here": say why, rather than wait for ever
    return (
      <Page>
        <Status loaded={places}>{() => null}</Status>
      </Page>
    );
  }
  if (places.state === 'ok' && !workspace) {
    return (
      <Page>
        <p className="muted">No workspaces yet. Make one in Workspaces.</p>
        <button type="button" onClick={() => go('workspaces')}>
          Open Workspaces
        </button>
      </Page>
    );
  }
  const open =
    people.loaded.state === 'ok' ? (people.loaded.data.people.find(person => person.id === openId) ?? null) : null;
  return (
    <div className="wsp-layout">
      <Page wide>
        <header className="wsv-head">
          <div>
            <div className="wsv-eyebrow">{workspace?.name ?? 'Workspace'}</div>
            <h1>People</h1>
          </div>
          <input
            type="search"
            className="work-search wsp-search"
            placeholder="Find a person"
            aria-label="Find a person"
            value={typed}
            onChange={event => setTyped(event.target.value)}
          />
        </header>
        <WorkspaceTabs current="ws-people" go={go} />
        <Status loaded={people.loaded}>
          {data =>
            data.people.length === 0 ? (
              <Empty icon={Users} title={query ? `No one called “${query}” here` : 'No one in this workspace yet'}>
                {query
                  ? 'Try a first name, or part of an email.'
                  : 'People Ava meets in this workspace’s calls, chats and groups show up here. You can move someone here from their page in any other workspace.'}
              </Empty>
            ) : (
              <table className="wsp-table" aria-label={`People in ${workspace?.name ?? 'this workspace'}`}>
                <thead>
                  <tr>
                    <th>Name</th>
                    <th>Role</th>
                    <th>Reach on</th>
                    <th>Follow-up</th>
                    <th>Last talked</th>
                  </tr>
                </thead>
                <tbody>
                  {data.people.map(person => (
                    <tr key={person.id} className={person.id === openId ? 'wsp-on' : undefined}>
                      <td>
                        <button
                          type="button"
                          className="wsp-name"
                          aria-expanded={person.id === openId}
                          onClick={() => setOpenId(person.id === openId ? null : person.id)}>
                          <Badge name={person.name} />
                          {person.name}
                        </button>
                      </td>
                      <td className="muted">{roleOf(person)}</td>
                      <td className="muted">{reachOn(person.contacts)}</td>
                      <td>
                        <span className="wsp-pill" title={followUp(person, taskList)}>
                          {followUp(person, taskList)}
                        </span>
                      </td>
                      <td className="muted">{sinceWords(person.lastSeen, now)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )
          }
        </Status>
      </Page>
      {open && workspace ? (
        <PersonPane
          key={open.id}
          person={open}
          workspace={workspace}
          workspaces={mirror?.workspaces ?? []}
          tasks={taskList}
          notes={notes}
          active={active}
          onClose={() => setOpenId(null)}
          onMoved={() => {
            setOpenId(null);
            people.reload();
          }}
          message={words => (startChat ?? ask)(words)}
        />
      ) : null}
    </div>
  );
}

function Badge({ name }: { name: string }) {
  return (
    <span className="work-avatar wsp-badge" aria-hidden style={{ background: `hsl(${badgeHue(name)} 32% 42%)` }}>
      {initials(name)}
    </span>
  );
}

function PersonPane(props: {
  person: DesktopPerson;
  workspace: { id: string; name: string };
  workspaces: readonly { id: string; name: string }[];
  tasks: readonly DesktopTask[];
  notes: readonly DesktopMemoryNote[];
  active: boolean;
  onClose: () => void;
  onMoved: () => void;
  message: (words: string) => void;
}) {
  const { person, workspace, workspaces, tasks, notes, active, onClose, onMoved, message } = props;
  const open = useMemo(() => openTasksFor(person, tasks), [person, tasks]);
  const remembered = useMemo(() => rememberedAbout(person, notes, workspace.id), [person, notes, workspace.id]);
  const meetings = useView(DESKTOP_MEETINGS_ROUTES.list, desktopMeetingsListReplySchema, {
    active,
    body: { query: person.name, workspace: workspace.id },
  });
  const [moveNote, setMoveNote] = useState<string | null>(null);
  const move = async (to: string | null) => {
    setMoveNote(null);
    try {
      await callView(DESKTOP_WORK_ROUTES.move, { kind: 'people', id: person.id, to }, desktopWorkMoveReplySchema);
      onMoved();
    } catch (error) {
      setMoveNote((error as Error).message);
    }
  };
  const first = person.name.split(/\s+/)[0] || person.name;
  return (
    <aside className="wsp-pane" aria-label={person.name}>
      <header>
        <Badge name={person.name} />
        <b>{person.name}</b>
        <button type="button" className="ghost icon" aria-label="Close" onClick={onClose}>
          <Icon icon={X} size={14} />
        </button>
      </header>
      <p className="muted">
        {roleOf(person)} · {workspace.name}
      </p>
      <h3>Open</h3>
      {open.length ? (
        open.map(task => (
          <div key={task.id} className="wsp-card">
            {task.title}
            <small>{task.due ? `Due ${task.due}` : 'No date'}</small>
          </div>
        ))
      ) : (
        <p className="muted wsp-none">Nothing open about {first} here.</p>
      )}
      <h3>History</h3>
      {meetings.loaded.state === 'ok' && meetings.loaded.data.meetings.length ? (
        meetings.loaded.data.meetings.slice(0, 5).map(meeting => (
          <div key={meeting.id} className="wsp-card">
            {meeting.title}
            <small>
              {new Date(meeting.startedAt).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}
            </small>
          </div>
        ))
      ) : (
        <p className="muted wsp-none">
          {person.lastSeen ? `Last seen ${person.lastSeen}.` : 'No meeting here names them yet.'}
        </p>
      )}
      <h3>Ava remembers</h3>
      {remembered.length ? (
        remembered.slice(0, 5).map(note => (
          <div key={note.id} className="wsp-card">
            {note.text}
            <small>Memory{note.workspaceId ? ` · ${workspace.name}` : ''}</small>
          </div>
        ))
      ) : (
        <p className="muted wsp-none">Nothing yet.</p>
      )}
      {person.contacts.length ? (
        <>
          <h3>Reach on</h3>
          <ul className="work-contacts">
            {person.contacts.map(contact => (
              <li key={contact}>{contact}</li>
            ))}
          </ul>
        </>
      ) : null}
      <div className="wsp-actions">
        <button type="button" onClick={() => message(messageWords(person.name))}>
          Message {first}…
        </button>
        <label className="wsp-move">
          <span className="muted">Move to</span>
          <select
            aria-label={`Move ${person.name} to`}
            value=""
            onChange={event => void move(event.target.value === 'general' ? null : event.target.value)}>
            <option value="" disabled>
              Choose…
            </option>
            {workspaces
              .filter(item => item.id !== workspace.id)
              .map(item => (
                <option key={item.id} value={item.id}>
                  {item.name}
                </option>
              ))}
            <option value="general">General</option>
          </select>
        </label>
      </div>
      {moveNote ? (
        <p className="note" role="alert">
          {moveNote}
        </p>
      ) : null}
    </aside>
  );
}

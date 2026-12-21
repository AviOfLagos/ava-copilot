import { ListChecks } from 'lucide-react';
import { DESKTOP_WORK_ROUTES, desktopTasksReplySchema } from '@protocol';
import type { DesktopTask } from '@protocol';
import { useEffect, useState } from 'react';
import { z } from 'zod';
import type { ViewProps } from '../registry';
import { callView, Empty, Page, Status, useView } from '../ui';
import '../inbox/work.css';
import { PENDING, TASKS_EMPTY, freshness, localDay, taskFrom, tasksDue, tasksIn } from '../inbox/work-text';
import type { TaskTab } from '../inbox/work-text';
import { AvaJobs } from './AvaJobs';

// The rail's badge: open tasks due today or before
let due: number | null = null;
export const tasksCount = () => due;
export const keepTasksCount = (tasks: readonly DesktopTask[]) => {
  due = tasksDue(tasks, localDay(new Date())) || null;
};

const setReply = z.object({ ok: z.literal(true) });
const TABS: { id: TaskTab; label: string }[] = [
  { id: 'open', label: 'Open' },
  { id: 'done', label: 'Done' },
  { id: 'dropped', label: 'Dropped' },
];

/**
 * The task board in the Ava window, as the extension's Tasks page (docs/desktop-port.md §3): Open, Done and Dropped.
 * A tick here reaches his board in the browser on its next tick; Ava's own tasks change in Ava Brain at once.
 */
export function TasksView({ active }: ViewProps) {
  const { loaded, reload } = useView(DESKTOP_WORK_ROUTES.tasksList, desktopTasksReplySchema, { active, everyMs: 5000 });
  const [tab, setTab] = useState<TaskTab>('open');
  const [error, setError] = useState<string | null>(null);
  // A task from his board he handed to Ava
  const [draft, setDraft] = useState<{ title: string; notes: string; taskId: string } | null>(null);

  useEffect(() => {
    if (loaded.state === 'ok') keepTasksCount(loaded.data.tasks);
  }, [loaded]);

  const set = async (task: DesktopTask, status: TaskTab) => {
    setError(null);
    try {
      await callView(DESKTOP_WORK_ROUTES.tasksSet, { id: task.id, status }, setReply);
    } catch (failure) {
      setError((failure as Error).message);
    }
    reload();
  };

  return (
    <Page>
      <header className="page-head">
        <h1>Tasks</h1>
        <p className="page-lead">What Ava is working on for you, and the to-dos you gave her.</p>
      </header>
      <AvaJobs active={active} draft={draft} onDraftUsed={() => setDraft(null)} />
      <Status loaded={loaded}>
        {data => {
          const note = freshness(data);
          const shown = tasksIn(data.tasks, tab);
          return (
            <>
              <header className="work-head">
                <h2>Your tasks</h2>
              </header>
              {note ? <div className="note note-wide">{note}</div> : null}
              {error ? <div className="note note-error note-wide">{error}</div> : null}
              <div className="chips work-filters" role="tablist" aria-label="Tasks">
                {TABS.map(item => (
                  <button
                    key={item.id}
                    type="button"
                    role="tab"
                    aria-selected={tab === item.id}
                    className={tab === item.id ? 'chip chip-on' : 'chip'}
                    onClick={() => setTab(item.id)}>
                    {item.label} {data.tasks.filter(task => task.status === item.id).length}
                  </button>
                ))}
              </div>
              {shown.length === 0 ? (
                <Empty
                  icon={ListChecks}
                  title={
                    tab === 'open' ? 'No to-dos right now' : tab === 'done' ? 'Nothing done yet' : 'Nothing dropped'
                  }>
                  {TASKS_EMPTY[tab]}
                </Empty>
              ) : (
                <ul className="work-list" aria-label={`${TABS.find(item => item.id === tab)?.label} tasks`}>
                  {shown.map(task => (
                    <TaskRow
                      key={task.id}
                      task={task}
                      onSet={status => void set(task, status)}
                      onGive={() => setDraft({ title: task.title, notes: task.notes, taskId: task.id })}
                    />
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

function TaskRow({ task, onSet, onGive }: { task: DesktopTask; onSet: (status: TaskTab) => void; onGive: () => void }) {
  const done = task.status !== 'open';
  const meta = [
    task.due ? `due ${task.due}` : null,
    task.owner,
    task.status === 'done' && task.doneOn ? `Done ${task.doneOn}` : null,
    task.status === 'dropped' && task.doneOn ? `${task.expired ? 'Expired' : 'Dropped'} ${task.doneOn}` : null,
    taskFrom(task.from),
  ].filter(Boolean);
  return (
    <li className="work-item work-task">
      <input
        type="checkbox"
        checked={done}
        aria-label={done ? `Reopen "${task.title}"` : `Mark "${task.title}" done`}
        onChange={() => onSet(done ? 'open' : 'done')}
      />
      <span className="work-words">
        <span className={done ? 'work-title work-crossed' : 'work-title'}>{task.title}</span>
        {meta.length ? <span className="work-meta muted">{meta.join(' · ')}</span> : null}
        {task.notes ? <span className="work-meta muted">{task.notes}</span> : null}
      </span>
      {task.source === 'ava' ? <span className="chip">Ava’s</span> : null}
      {task.doing ? <span className="chip chip-live">Doing</span> : null}
      {task.pending ? <span className="chip chip-muted">{PENDING}</span> : null}
      {task.status === 'open' ? (
        <button type="button" className="ghost" aria-label={`Ava, do "${task.title}"`} onClick={onGive}>
          Ava, do this
        </button>
      ) : null}
      {task.status === 'open' ? (
        <button type="button" className="ghost" aria-label={`Drop "${task.title}"`} onClick={() => onSet('dropped')}>
          Drop
        </button>
      ) : null}
    </li>
  );
}

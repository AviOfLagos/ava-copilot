import { ListChecks } from 'lucide-react';
import { DESKTOP_WORK_ROUTES, desktopTasksReplySchema } from '@protocol';
import { useEffect, useState } from 'react';
import { z } from 'zod';
import type { ViewProps } from '../registry';
import { Empty, Status, callView, useView } from '../ui';
import { taskState, tasksInOrder } from './sections-text';
import { MoveTo, WsPage, WsPane, useShownWorkspace } from './WsSection';

const setReply = z.object({ ok: z.literal(true) });

/** Tasks inside a workspace (#422): its tasks, open first, and a pane to mark one done, reopen it or move it. */
export function WorkspaceTasksView({ active, go, workspace: chosen = null }: ViewProps) {
  const shown = useShownWorkspace(active, chosen);
  const [openId, setOpenId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => setOpenId(null), [shown.id]);
  const tasks = useView(DESKTOP_WORK_ROUTES.tasksList, desktopTasksReplySchema, {
    active: active && shown.id !== null,
    everyMs: 10_000,
    body: { workspace: shown.id },
  });
  const list = tasks.loaded.state === 'ok' ? tasksInOrder(tasks.loaded.data.tasks) : [];
  const open = list.find(task => task.id === openId) ?? null;
  const set = async (id: string, status: 'open' | 'done') => {
    setError(null);
    try {
      await callView(DESKTOP_WORK_ROUTES.tasksSet, { id, status }, setReply);
    } catch (failure) {
      setError((failure as Error).message);
    }
    tasks.reload();
  };
  return (
    <WsPage
      title="Tasks"
      current="ws-tasks"
      go={go}
      shown={shown}
      pane={
        open && shown.workspace ? (
          <WsPane key={open.id} title={open.title} onClose={() => setOpenId(null)}>
            <p className="muted">
              {taskState(open)}
              {open.due ? ` · due ${open.due}` : ''}
              {open.owner ? ` · ${open.owner}` : ''}
              {open.pending ? ' · waits for the browser' : ''}
            </p>
            {open.notes ? <p className="wsp-text">{open.notes}</p> : null}
            <p className="muted wsp-none">
              {open.source === 'ava' ? 'Ava’s own task.' : 'On your board in the browser.'}
            </p>
            <div className="wsp-actions">
              {open.status === 'open' ? (
                <button type="button" onClick={() => void set(open.id, 'done')}>
                  Mark done
                </button>
              ) : (
                <button type="button" onClick={() => void set(open.id, 'open')}>
                  Open again
                </button>
              )}
              <MoveTo
                kind="tasks"
                id={open.id}
                title={open.title}
                here={shown.workspace.id}
                workspaces={shown.workspaces}
                onMoved={() => {
                  setOpenId(null);
                  tasks.reload();
                }}
              />
            </div>
          </WsPane>
        ) : null
      }>
      {error ? (
        <div className="note note-error" role="alert">
          {error}
        </div>
      ) : null}
      <Status loaded={tasks.loaded}>
        {() =>
          list.length === 0 ? (
            <Empty icon={ListChecks} title="No tasks in this workspace yet">
              Tasks from this workspace’s chats, meetings and groups show up here. Move one here from any other
              workspace.
            </Empty>
          ) : (
            <table className="wsp-table" aria-label={`Tasks in ${shown.workspace?.name ?? 'this workspace'}`}>
              <thead>
                <tr>
                  <th>Task</th>
                  <th>State</th>
                  <th>Due</th>
                  <th>Who</th>
                </tr>
              </thead>
              <tbody>
                {list.map(task => (
                  <tr key={task.id} className={task.id === openId ? 'wsp-on' : undefined}>
                    <td>
                      <button
                        type="button"
                        className={`wsp-name${task.status === 'open' ? '' : ' wsp-past'}`}
                        aria-expanded={task.id === openId}
                        onClick={() => setOpenId(task.id === openId ? null : task.id)}>
                        {task.title}
                      </button>
                    </td>
                    <td>
                      <span className="wsp-pill">{taskState(task)}</span>
                    </td>
                    <td className="muted">{task.due ?? '—'}</td>
                    <td className="muted">{task.owner ?? (task.source === 'ava' ? 'Ava' : '—')}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )
        }
      </Status>
    </WsPage>
  );
}

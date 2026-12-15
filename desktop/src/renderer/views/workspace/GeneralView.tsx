import type { WorkspacesMirror } from '@protocol';
import type { ViewProps } from '../registry';
import { Page, Status } from '../ui';
import { useWorkspaces, WaitingChip } from '../workspaces/data';
import { KIND_WORDS, waiting } from '../workspaces/workspaces-text';
import { generalRows } from './place-text';
import './workspace.css';

/**
 * General, "to place" (direction B, issue #420): what is in no workspace yet, each with Ava's guess and a one-click
 * "Yes, <workspace>". That click is his own placing (`item-move`), so Ava never moves it again; nothing here moves
 * on its own.
 */
export function GeneralView({ active, go }: ViewProps) {
  const { loaded, change, notes } = useWorkspaces(active);
  return (
    <Page wide>
      <header className="wsv-head">
        <div>
          <div className="wsv-eyebrow">General</div>
          <h1>To place</h1>
          <p className="muted wsv-lead">
            Things Ava is not sure about land here first. Nothing moves until you say so, and what you placed yourself
            stays put.
          </p>
        </div>
        <button type="button" className="ghost" onClick={() => go('workspaces')}>
          All workspaces
        </button>
      </header>
      <Status loaded={loaded}>
        {reply => (
          <>
            {notes(reply)}
            {reply.mirror ? (
              <Rows mirror={reply.mirror} reply={reply} change={change} />
            ) : (
              <p className="muted">The browser has not sent its workspaces yet.</p>
            )}
          </>
        )}
      </Status>
    </Page>
  );
}

function Rows({
  mirror,
  reply,
  change,
}: {
  mirror: WorkspacesMirror;
  reply: Parameters<typeof waiting>[0];
  change: ReturnType<typeof useWorkspaces>['change'];
}) {
  const rows = generalRows(mirror);
  if (!rows.length) return <p className="muted wsv-none">Everything has a workspace.</p>;
  const move = (row: (typeof rows)[number], to: string) =>
    void change(
      { kind: 'item-move', ref: { kind: row.kind, id: row.id }, from: null, to },
      undefined,
      'Move saved: the browser makes it.',
    );
  return (
    <section className="wsv-panel" aria-label="To place">
      <h2>
        In no workspace
        <span className="wsv-n">
          {mirror.unplacedCount > mirror.unplaced.length
            ? `${mirror.unplaced.length} of ${mirror.unplacedCount} shown`
            : mirror.unplacedCount}
        </span>
      </h2>
      <ul>
        {rows.map(row => {
          const moving = waiting(
            reply,
            next => next.kind === 'item-move' && next.ref.kind === row.kind && next.ref.id === row.id,
          );
          return (
            <li key={`${row.kind}:${row.id}`}>
              <span className="wsv-kind">{KIND_WORDS[row.kind]}</span>
              <span className="wsv-title">{row.title || '(untitled)'}</span>
              {moving ? <WaitingChip /> : null}
              {row.guess ? (
                <button type="button" disabled={moving} onClick={() => move(row, row.guess!.workspaceId)}>
                  Yes, {row.guess.workspaceName}
                </button>
              ) : null}
              <select
                aria-label={`Move ${row.title} to`}
                value=""
                disabled={moving}
                onChange={event => event.target.value && move(row, event.target.value)}>
                <option value="">{row.guess ? 'Somewhere else…' : 'Move to…'}</option>
                {mirror.workspaces.map(workspace => (
                  <option key={workspace.id} value={workspace.id}>
                    {workspace.name}
                  </option>
                ))}
              </select>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

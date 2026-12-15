import { X } from 'lucide-react';
import { DESKTOP_WORK_ROUTES, desktopWorkMoveReplySchema } from '@protocol';
import type { WORK_MOVE_KINDS } from '@protocol';
import { useEffect, useState } from 'react';
import type { ReactNode } from 'react';
import { Icon } from '../../icons';
import { Page, Status, callView } from '../ui';
import { useWorkspaces } from '../workspaces/data';
import { shownWorkspace } from './place-text';
import { WorkspaceTabs } from './WorkspaceTabs';
import './workspace.css';

/**
 * The frame of a workspace's own pages (direction B, #421, #422): the workspace shown (the one picked in the rail, else
 * the default), its name over the page's title, the row of its pages, a list, and the pane of the thing he opened.
 */
export function useShownWorkspace(active: boolean, chosen: string | null) {
  const { loaded: places } = useWorkspaces(active);
  const mirror = places.state === 'ok' ? places.data.mirror : null;
  const workspace = mirror ? shownWorkspace(mirror, chosen) : null;
  return { places, workspace, workspaces: mirror?.workspaces ?? [], id: workspace?.id ?? null };
}

/** A search box that sends once he stops typing for a moment. */
export function useSettledSearch(): { typed: string; setTyped: (words: string) => void; query: string } {
  const [typed, setTyped] = useState('');
  const [query, setQuery] = useState('');
  useEffect(() => {
    const timer = setTimeout(() => setQuery(typed.trim()), 250);
    return () => clearTimeout(timer);
  }, [typed]);
  return { typed, setTyped, query };
}

export function WsPage(props: {
  title: string;
  current: string;
  go: (id: string) => void;
  shown: ReturnType<typeof useShownWorkspace>;
  search?: { typed: string; setTyped: (words: string) => void; placeholder: string };
  pane?: ReactNode;
  children: ReactNode;
}) {
  const { title, current, go, shown, search, pane, children } = props;
  if (shown.places.state === 'error' && !shown.workspace) {
    return (
      <Page>
        <Status loaded={shown.places}>{() => null}</Status>
      </Page>
    );
  }
  if (shown.places.state === 'ok' && !shown.workspace) {
    return (
      <Page>
        <p className="muted">No workspaces yet. Make one in Workspaces.</p>
        <button type="button" onClick={() => go('workspaces')}>
          Open Workspaces
        </button>
      </Page>
    );
  }
  return (
    <div className="wsp-layout">
      <Page wide>
        <header className="wsv-head">
          <div>
            <div className="wsv-eyebrow">{shown.workspace?.name ?? 'Workspace'}</div>
            <h1>{title}</h1>
          </div>
          {search ? (
            <input
              type="search"
              className="work-search wsp-search"
              placeholder={search.placeholder}
              aria-label={search.placeholder}
              value={search.typed}
              onChange={event => search.setTyped(event.target.value)}
            />
          ) : null}
        </header>
        <WorkspaceTabs current={current} go={go} />
        {children}
      </Page>
      {pane}
    </div>
  );
}

/** The pane beside a list: a title, a close button, and what is in it. */
export function WsPane({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  return (
    <aside className="wsp-pane" aria-label={title}>
      <header>
        <b>{title}</b>
        <button type="button" className="ghost icon" aria-label="Close" onClick={onClose}>
          <Icon icon={X} size={14} />
        </button>
      </header>
      {children}
    </aside>
  );
}

/** "Move to" another workspace or General: his click, sent to Ava Brain (#429), which hands it on to the browser. */
export function MoveTo(props: {
  kind: (typeof WORK_MOVE_KINDS)[number];
  id: string;
  title: string;
  here: string;
  workspaces: readonly { id: string; name: string }[];
  onMoved: () => void;
}) {
  const { kind, id, title, here, workspaces, onMoved } = props;
  const [note, setNote] = useState<string | null>(null);
  const move = async (to: string | null) => {
    setNote(null);
    try {
      await callView(DESKTOP_WORK_ROUTES.move, { kind, id, to }, desktopWorkMoveReplySchema);
      onMoved();
    } catch (error) {
      setNote((error as Error).message);
    }
  };
  return (
    <>
      <label className="wsp-move">
        <span className="muted">Move to</span>
        <select
          aria-label={`Move ${title} to`}
          value=""
          onChange={event => void move(event.target.value === 'general' ? null : event.target.value)}>
          <option value="" disabled>
            Choose…
          </option>
          {workspaces
            .filter(item => item.id !== here)
            .map(item => (
              <option key={item.id} value={item.id}>
                {item.name}
              </option>
            ))}
          <option value="general">General</option>
        </select>
      </label>
      {note ? (
        <p className="note" role="alert">
          {note}
        </p>
      ) : null}
    </>
  );
}

import { House, Inbox, Plus, SlidersHorizontal } from 'lucide-react';
import { Icon } from '../icons';
import { monogram, squareColor } from './nav';
import type { RailWorkspace } from './nav';
import './shell.css';

/**
 * The narrow rail at the window's left edge (direction B, #417): Ava, General (what is in no workspace yet), one
 * square per workspace, and Home and Settings at the foot. The tree beside it (rail.tsx) shows the chosen workspace.
 */
export function WorkspaceRail({
  view,
  items,
  current,
  toPlace,
  onChoose,
  onView,
  homeCount,
}: {
  view: string;
  items: RailWorkspace[];
  current: RailWorkspace | null;
  toPlace: number;
  onChoose: (id: string) => void;
  onView: (view: string) => void;
  // What waits for his click, on the Home button
  homeCount: number;
}) {
  const onWorkspaces = view === 'workspaces';
  // A workspace's overview and its own pages (People, Tasks…) all belong to the square
  const onOverview = view === 'workspace' || view.startsWith('ws-');

  return (
    <nav className="ws-rail" aria-label="Workspaces">
      <div className="ws-rail-lights" />
      <span className="orb ws-rail-orb" aria-hidden />
      <button
        type="button"
        className="ws-square ws-general"
        title={toPlace ? `General: ${toPlace} not in a workspace yet` : 'General: nothing to place'}
        aria-label={toPlace ? `General, ${toPlace} to place` : 'General'}
        aria-current={view === 'general' ? 'page' : undefined}
        onClick={() => onView('general')}>
        <Icon icon={Inbox} size={17} />
        {toPlace ? (
          <span className="ws-badge" aria-hidden>
            {toPlace > 99 ? '99+' : toPlace}
          </span>
        ) : null}
      </button>
      <span className="ws-rule" aria-hidden />
      <div className="ws-list">
        {items.map(item => (
          <button
            key={item.id}
            type="button"
            className="ws-square"
            style={{ background: squareColor(item.id) }}
            aria-current={current?.id === item.id ? (onOverview ? 'page' : 'true') : undefined}
            aria-label={item.name}
            title={item.name}
            onClick={() => onChoose(item.id)}>
            {monogram(item.name)}
          </button>
        ))}
        <button
          type="button"
          className="ws-square ws-add"
          aria-label="Workspaces"
          aria-current={onWorkspaces ? 'page' : undefined}
          title={items.length ? 'Workspaces' : 'Workspaces: they come from the browser'}
          onClick={() => onView('workspaces')}>
          <Icon icon={Plus} size={16} />
        </button>
      </div>
      <span className="ws-grow" />
      <button
        type="button"
        className="ws-foot"
        aria-label={homeCount ? `Home, ${homeCount} waiting for you` : 'Home'}
        aria-current={view === 'home' ? 'page' : undefined}
        title={homeCount ? `Home: ${homeCount} waiting for you` : 'Home'}
        onClick={() => onView('home')}>
        <Icon icon={House} size={18} />
        {homeCount ? <span className="ws-dot" aria-hidden /> : null}
      </button>
      <button
        type="button"
        className="ws-foot"
        aria-label="Settings"
        aria-current={view === 'settings' ? 'page' : undefined}
        title="Settings"
        onClick={() => onView('settings')}>
        <Icon icon={SlidersHorizontal} size={18} />
      </button>
    </nav>
  );
}

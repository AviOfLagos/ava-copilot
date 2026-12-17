import { listViews } from '../registry';

// A workspace's pages (direction B): its overview, then what is in it. A page not built yet is left out
const TABS = [
  { id: 'workspace', label: 'Overview' },
  { id: 'ws-people', label: 'People' },
  { id: 'ws-tasks', label: 'Tasks' },
  { id: 'ws-meetings', label: 'Meetings' },
  { id: 'ws-knowledge', label: 'Knowledge' },
  { id: 'ws-memory', label: 'Memory' },
];

/** The row of a workspace's pages, under its name. */
export function WorkspaceTabs({ current, go }: { current: string; go: (id: string) => void }) {
  const built = new Set(listViews().map(view => view.id));
  return (
    <nav className="wsv-tabs" aria-label="This workspace">
      {TABS.filter(tab => built.has(tab.id)).map(tab => (
        <button
          key={tab.id}
          type="button"
          className="ghost"
          aria-current={tab.id === current ? 'page' : undefined}
          onClick={() => go(tab.id)}>
          {tab.label}
        </button>
      ))}
    </nav>
  );
}

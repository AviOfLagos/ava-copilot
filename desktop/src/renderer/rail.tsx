import type { BrainView } from '../shared/ipc';
import { listViews } from './views/registry';

/** The window's left rail (Nextmail's shell, docs/desktop-app.md): views, New chat, and how Ava Brain is. */

// The built-in views, and any a feature registers (views/registry.ts) by its id
export type View = string;
type BuiltIn = 'chat' | 'keys' | 'agents' | 'settings';

export const VIEW_TITLE: Record<BuiltIn, string> = {
  chat: 'Chat',
  keys: 'Keys',
  agents: 'Agents',
  settings: 'Settings',
};

/** A view's title: a built-in's, a registered one's, or its id. */
export function viewTitle(view: View): string {
  return VIEW_TITLE[view as BuiltIn] ?? listViews().find(item => item.id === view)?.title ?? view;
}

const RAIL_KEY = 'ava-rail-collapsed';

/** Whether he folded the rail last time (it opens unfolded). */
export function railCollapsed(storage: Pick<Storage, 'getItem'> = localStorage): boolean {
  try {
    return storage.getItem(RAIL_KEY) === '1';
  } catch {
    return false;
  }
}

export function keepRailCollapsed(collapsed: boolean, storage: Pick<Storage, 'setItem'> = localStorage): void {
  try {
    storage.setItem(RAIL_KEY, collapsed ? '1' : '0');
  } catch {
    // A full or closed storage only forgets the fold
  }
}

export type StatusTone = 'ok' | 'off' | 'hold';

/** Ava Brain, the browser and WhatsApp in a line each, as the rail shows them. */
export function statusLines(brain: BrainView | null): { label: string; tone: StatusTone }[] {
  if (!brain) return [{ label: 'Looking for Ava Brain…', tone: 'off' }];
  if (brain.state === 'off') return [{ label: brain.message, tone: 'off' }];
  return [
    { label: `Ava Brain ${brain.version}`, tone: 'ok' },
    // With Ava's own model the browser is a plug-in, not a wait: closed is not a warning
    {
      label: brain.browserOpen ? 'Browser connected' : 'Browser closed',
      tone: brain.browserOpen ? 'ok' : brain.assistantReady ? 'off' : 'hold',
    },
    {
      label: `WhatsApp ${brain.whatsapp === 'linked' ? 'linked' : brain.whatsapp.replace('_', ' ')}`,
      tone: brain.whatsapp === 'linked' ? 'ok' : 'off',
    },
  ];
}

const paths: Record<BuiltIn | 'plus' | 'rail', string> = {
  chat: 'M4 5.5A2.5 2.5 0 0 1 6.5 3h11A2.5 2.5 0 0 1 20 5.5v8a2.5 2.5 0 0 1-2.5 2.5H10l-4.5 4v-4h0A1.5 1.5 0 0 1 4 14.5z',
  keys: 'M14.5 4a5.5 5.5 0 1 1-4.9 8L4 17.6V20h3v-2h2v-2h2l1.1-1.1A5.5 5.5 0 0 1 14.5 4zm1.5 3.5a1.5 1.5 0 1 0 0 3 1.5 1.5 0 0 0 0-3z',
  agents:
    'M12 3l1.8 4.7L18.5 9.5 13.8 11.3 12 16l-1.8-4.7L5.5 9.5l4.7-1.8zM18.5 15l.9 2.1 2.1.9-2.1.9-.9 2.1-.9-2.1-2.1-.9 2.1-.9z',
  settings:
    'M12 8.5a3.5 3.5 0 1 1 0 7 3.5 3.5 0 0 1 0-7zM10.6 3h2.8l.5 2.3 1.6.9 2.2-.8 1.4 2.4-1.7 1.6v1.8l1.7 1.6-1.4 2.4-2.2-.8-1.6.9-.5 2.3h-2.8l-.5-2.3-1.6-.9-2.2.8-1.4-2.4 1.7-1.6v-1.8L4.9 8.8l1.4-2.4 2.2.8 1.6-.9z',
  plus: 'M12 5v14M5 12h14',
  rail: 'M4 5h16v14H4zM9.5 5v14',
};

export function Icon({ name, path }: { name?: keyof typeof paths; path?: string }) {
  const stroke = name === 'plus' || name === 'rail';
  return (
    <svg
      className="icon-svg"
      viewBox="0 0 24 24"
      width="16"
      height="16"
      aria-hidden
      fill={stroke ? 'none' : 'currentColor'}
      stroke={stroke ? 'currentColor' : 'none'}
      strokeWidth={stroke ? 1.8 : undefined}
      strokeLinecap="round"
      strokeLinejoin="round">
      <path d={path ?? (name ? paths[name] : '')} />
    </svg>
  );
}

interface RailItem {
  id: View;
  title: string;
  builtIn?: BuiltIn;
  icon?: string;
  count?: () => number | null;
}

/** Chat first, then the features by their order (Keys and Agents among them), Settings last. */
export function railItems(): RailItem[] {
  const builtIn = (id: BuiltIn, order: number) => ({ id, title: VIEW_TITLE[id], builtIn: id, order });
  const middle = [
    builtIn('keys', 80),
    builtIn('agents', 90),
    ...listViews().map(item => ({
      id: item.id,
      title: item.title,
      icon: item.icon,
      order: item.order,
      count: item.count,
    })),
  ].sort((a, b) => a.order - b.order);
  return [
    { id: 'chat', title: 'Chat', builtIn: 'chat' },
    ...middle,
    { id: 'settings', title: 'Settings', builtIn: 'settings' },
  ];
}

export function Rail({
  view,
  onView,
  counts,
  brain,
  collapsed,
  open,
  onNewChat,
}: {
  view: View;
  onView: (view: View) => void;
  // How many wait for him on a view
  counts: Partial<Record<View, number>>;
  brain: BrainView | null;
  collapsed: boolean;
  // The drawer, in a narrow window
  open: boolean;
  onNewChat: () => void;
}) {
  return (
    <aside className="rail" data-collapsed={collapsed || undefined} data-open={open || undefined} aria-label="Ava">
      <div className="rail-lights" />
      <div className="rail-brand">
        <span className="orb" aria-hidden />
        <span className="rail-label">Ava</span>
      </div>
      <button type="button" className="primary rail-new" onClick={onNewChat} title="New chat">
        <Icon name="plus" />
        <span className="rail-label">New chat</span>
      </button>
      <nav className="rail-nav" aria-label="Views">
        {railItems().map(item => {
          const count = counts[item.id] ?? item.count?.() ?? 0;
          return (
            <button
              key={item.id}
              type="button"
              className="rail-row"
              aria-current={view === item.id ? 'page' : undefined}
              title={count ? `${item.title} (${count} waiting)` : item.title}
              onClick={() => onView(item.id)}>
              {item.builtIn ? <Icon name={item.builtIn} /> : <Icon path={item.icon} />}
              <span className="rail-label">{item.title}</span>
              {count ? (
                <span className="badge" aria-label={`${count} waiting for you`}>
                  {count}
                </span>
              ) : null}
            </button>
          );
        })}
      </nav>
      <ul className="rail-status" aria-label="Status">
        {statusLines(brain).map(line => (
          <li key={line.label} className={`status status-${line.tone}`} title={line.label}>
            <span className="dot" aria-hidden />
            <span className="rail-label">{line.label}</span>
          </li>
        ))}
      </ul>
    </aside>
  );
}

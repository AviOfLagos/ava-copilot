import { Bot, KeyRound, MessageSquare, Plus, SlidersHorizontal } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import type { BrainView } from '../shared/ipc';
import { Icon } from './icons';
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

const BUILT_IN_ICON: Record<BuiltIn, LucideIcon> = {
  chat: MessageSquare,
  keys: KeyRound,
  agents: Bot,
  settings: SlidersHorizontal,
};

interface RailItem {
  id: View;
  title: string;
  builtIn?: BuiltIn;
  icon?: LucideIcon;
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
        <Icon icon={Plus} />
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
              {item.builtIn ? (
                <Icon icon={BUILT_IN_ICON[item.builtIn]} />
              ) : item.icon ? (
                <Icon icon={item.icon} />
              ) : null}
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

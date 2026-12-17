import { Bot, KeyRound, MessageSquare, PanelLeft, Plus, SlidersHorizontal } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import type { BrainView } from '../shared/ipc';
import { Icon } from './icons';
import { listViews } from './views/registry';

/**
 * The tree beside the workspace rail (direction B, #417; shell/WorkspaceRail.tsx): the chosen workspace's name, New
 * chat, the places, and how Ava Brain is. It folds to icons (⌘\ or ⌘B), and is a drawer when the window is narrow.
 */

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
  order: number;
}

export interface RailGroup {
  title: string;
  items: RailItem[];
}

/**
 * The places in three plain groups, by their order (a feature's place lands in its group by its order alone):
 * his day, what Ava knows about his world, and setting Ava up. Help and Settings (order 95 and up) stay at the foot,
 * always in sight however short the window.
 */
const GROUPS: { title: string; below: number }[] = [
  { title: 'Your day', below: 30 },
  { title: 'What Ava knows', below: 50 },
  { title: 'Set up Ava', below: 95 },
  { title: '', below: Infinity },
];

export function railGroups(items: RailItem[] = railItems()): { groups: RailGroup[]; foot: RailItem[] } {
  const groups = GROUPS.map(group => ({ title: group.title, items: [] as RailItem[] }));
  for (const item of items) {
    const at = GROUPS.findIndex(group => item.order < group.below);
    groups[at].items.push(item);
  }
  const foot = groups.pop()!.items;
  return { groups: groups.filter(group => group.items.length), foot };
}

/** Home, then Chat, then the features by their order (Keys and Agents among them), Settings last. */
export function railItems(): RailItem[] {
  const builtIn = (id: BuiltIn, order: number) => ({ id, title: VIEW_TITLE[id], builtIn: id, order });
  const middle = [
    builtIn('keys', 80),
    builtIn('agents', 90),
    ...listViews()
      .filter(item => item.inTree !== false)
      .map(item => ({
        id: item.id,
        title: item.title,
        icon: item.icon,
        order: item.order,
        count: item.count,
      })),
  ].sort((a, b) => a.order - b.order);
  // A place ordered below 0 (Home) comes before Chat
  const first = middle.filter(item => item.order < 0);
  return [
    ...first,
    { id: 'chat', title: 'Chat', builtIn: 'chat', order: 0 },
    ...middle.filter(item => item.order >= 0),
    { id: 'settings', title: 'Settings', builtIn: 'settings', order: 100 },
  ];
}

function RailRow({
  item,
  current,
  count,
  onView,
}: {
  item: RailItem;
  current: boolean;
  count: number;
  onView: (view: View) => void;
}) {
  return (
    <button
      type="button"
      className="rail-row"
      aria-current={current ? 'page' : undefined}
      title={count ? `${item.title} (${count} waiting)` : item.title}
      onClick={() => onView(item.id)}>
      {item.builtIn ? <Icon icon={BUILT_IN_ICON[item.builtIn]} /> : item.icon ? <Icon icon={item.icon} /> : null}
      <span className="rail-label">{item.title}</span>
      {count ? (
        <span className="badge" aria-label={`${count} waiting for you`}>
          {count}
        </span>
      ) : null}
    </button>
  );
}

export function Rail({
  view,
  onView,
  counts,
  brain,
  collapsed,
  open,
  onNewChat,
  workspace,
  onFold,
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
  // The workspace chosen in the rail, shown at the top (null: none yet)
  workspace: string | null;
  onFold: () => void;
}) {
  const { groups, foot } = railGroups();
  const countOf = (item: RailItem) => counts[item.id] ?? item.count?.() ?? 0;
  return (
    <aside className="rail" data-collapsed={collapsed || undefined} data-open={open || undefined} aria-label="Ava">
      <div className="rail-lights" />
      <div className="rail-brand">
        <span className="rail-label rail-workspace" title={workspace ?? 'Ava'}>
          {workspace ?? 'Ava'}
        </span>
        <button
          type="button"
          className="icon rail-fold"
          aria-label={collapsed ? 'Unfold the sidebar (⌘\\)' : 'Fold the sidebar (⌘\\)'}
          title={collapsed ? 'Unfold (⌘\\ or ⌘B)' : 'Fold (⌘\\ or ⌘B)'}
          aria-expanded={!collapsed}
          onClick={onFold}>
          <Icon icon={PanelLeft} size={15} />
        </button>
      </div>
      <button type="button" className="primary rail-new" onClick={onNewChat} title="New chat (⌘N)">
        <Icon icon={Plus} />
        <span className="rail-label">New chat</span>
        <kbd className="rail-kbd" aria-hidden>
          ⌘N
        </kbd>
      </button>
      <nav className="rail-nav" aria-label="Views">
        {groups.map(group => (
          <div key={group.title} className="rail-group" role="group" aria-label={group.title}>
            <h2 className="rail-group-title" aria-hidden>
              {group.title}
            </h2>
            {group.items.map(item => (
              <RailRow key={item.id} item={item} current={view === item.id} count={countOf(item)} onView={onView} />
            ))}
          </div>
        ))}
      </nav>
      {foot.length ? (
        <div className="rail-group rail-foot" role="group" aria-label="Help and settings">
          {foot.map(item => (
            <RailRow key={item.id} item={item} current={view === item.id} count={countOf(item)} onView={onView} />
          ))}
        </div>
      ) : null}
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

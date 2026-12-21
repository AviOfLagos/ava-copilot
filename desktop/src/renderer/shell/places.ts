/**
 * Where each page of the window lives (the tidy-up after direction B): the tree keeps what he uses every day, what Ava
 * knows sits under Knowledge as tabs, and setting Ava up, with the features still in preview, sits in Settings.
 * Nothing is removed: a page moved here keeps its id, and opening that id lands where the page now is.
 */

/** The tree, in this order; Help and Settings stay at its foot. A page registered later shows at the end. */
export const TREE = ['home', 'chat', 'inbox', 'tasks', 'knowledge'];

/** Pages shown as tabs of one place in the tree: the first is the place's own row. */
export const HUBS: Record<string, { id: string; label: string }[]> = {
  knowledge: [
    { id: 'knowledge', label: 'Knowledge base' },
    { id: 'memory', label: 'Memory' },
    { id: 'people', label: 'People' },
    { id: 'meetings', label: 'Meetings' },
  ],
};

/** The place in the tree a page belongs to: itself, or the hub it is a tab of. */
export function placeOf(view: string): string {
  for (const [hub, tabs] of Object.entries(HUBS)) if (tabs.some(tab => tab.id === view)) return hub;
  return view;
}

/** The tabs to show above a page, or null when it is not part of a hub. */
export function hubTabs(view: string): { id: string; label: string }[] | null {
  return HUBS[placeOf(view)] ?? null;
}

/** Reached from somewhere else, not from the tree: Today from Home's Today card. */
export const OFF_TREE = ['today'];

export interface SettingsPlace {
  // The pane's id in Settings (the page's own id)
  pane: string;
  label: string;
  group: string;
  // Labs only: how far along it is, in one honest line
  status?: string;
}

/** Pages that are Settings panes now, in the order they are listed in their group. */
export const IN_SETTINGS: Record<string, SettingsPlace> = {
  models: { pane: 'models', label: 'Models and usage', group: 'Ava' },
  skills: { pane: 'skills', label: 'Skills', group: 'Ava' },
  workflows: { pane: 'workflows', label: 'Workflows', group: 'Ava' },
  workspaces: { pane: 'workspaces', label: 'Workspaces', group: 'Workspaces' },
  products: { pane: 'products', label: 'Product', group: 'Workspaces' },
  audience: { pane: 'audience', label: 'Audience', group: 'Workspaces' },
  connections: { pane: 'connections', label: 'Connections', group: 'Connections' },
  keys: { pane: 'keys', label: 'Ava Keys', group: 'Safety' },
  twin: {
    pane: 'twin',
    label: 'Twin',
    group: 'Labs',
    status: 'Preview. Drafts replies from chat exports you add. It is still learning and gets some wrong.',
  },
  agents: {
    pane: 'agents',
    label: 'Agent team',
    group: 'Labs',
    status: 'Preview. Your agent team lives in the browser; this shows what it last sent.',
  },
  growth: {
    pane: 'growth',
    label: 'Numbers',
    group: 'Labs',
    status: 'Preview. Reads numbers only from products that have an agent API.',
  },
};

/** The Settings pane a page opens as, or null when it is a page of its own. */
export function settingsPaneFor(view: string): string | null {
  return IN_SETTINGS[view]?.pane ?? null;
}

/** Whether the tree lists this page (a feature not placed here keeps its row). */
export function inTree(view: string): boolean {
  if (IN_SETTINGS[view] || OFF_TREE.includes(view)) return false;
  return placeOf(view) === view;
}

/** The tree's order for a page; one not named in TREE comes after those that are. */
export function treeOrder(view: string): number {
  const at = TREE.indexOf(view);
  return at === -1 ? TREE.length : at;
}

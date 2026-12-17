import { IN_SETTINGS } from '../../shell/places';
import type { SettingsSection } from '../registry';

/**
 * The side index of Settings (#348, grouped in direction B #423): one pane at a time. General, the model and macOS's
 * permissions are the window's own; every registered section is a pane of its own, and the technical ones share
 * Advanced, last. The panes keep their words and order; the groups only gather them.
 */
export interface SettingsPane {
  id: string;
  label: string;
  // A page that moved here (shell/places.ts): drawn by the window, not by a settings section
  page?: boolean;
  // Labs: how far along it is, in one line
  status?: string;
}

export interface SettingsGroup {
  title: string;
  panes: SettingsPane[];
}

/**
 * Every pane, in order. `pages` are the ids of the pages the window can draw here (shell/places.ts): a page it cannot
 * draw, or a feature that is not registered, leaves its pane out.
 */
export function settingsPanes(sections: SettingsSection[], pages: string[] = []): SettingsPane[] {
  const drawable = new Set(pages);
  return [
    { id: 'general', label: 'General' },
    { id: 'model', label: 'Model' },
    { id: 'mac', label: 'Get Ava ready' },
    // The pages before the sections, so Models and usage sits under Model
    ...Object.entries(IN_SETTINGS)
      .filter(([view]) => drawable.has(view))
      .map(([, place]) => ({ id: place.pane, label: place.label, page: true, status: place.status })),
    ...sections
      .filter(section => !section.advanced && section.id !== 'general')
      .map(section => ({ id: section.id, label: section.title })),
    { id: 'advanced', label: 'Advanced' },
  ];
}

// Where each pane sits in the index; a pane not named here goes to System
const GROUP_OF: Record<string, string> = {
  general: 'You',
  voice: 'You',
  rounds: 'You',
  mac: 'You',
  model: 'Ava',
  personalities: 'Ava',
  skills: 'Ava',
  meetings: 'Ava',
  'self-reports': 'Connections',
  permissions: 'Safety',
  privacy: 'Safety',
  diagnostics: 'System',
  advanced: 'System',
};
const GROUPS = ['You', 'Ava', 'Workspaces', 'Connections', 'Safety', 'Labs', 'System'];
// The pages that moved here sit in the group shell/places.ts gives them
for (const place of Object.values(IN_SETTINGS)) GROUP_OF[place.pane] = place.group;

/** The panes in their groups, each group in the panes' own order; empty groups are left out. */
export function settingsGroups(panes: SettingsPane[]): SettingsGroup[] {
  return GROUPS.map(title => ({
    title,
    panes: panes.filter(pane => (GROUP_OF[pane.id] ?? 'System') === title),
  })).filter(group => group.panes.length);
}

// The titles of the settings inside the window's own panes, so a search finds them too
const INSIDE: Record<string, string> = {
  general:
    'Look Theme Text size Spacing Names Assistant name How it writes Response style Spending Daily cap Updates Startup',
  model: 'API key Provider',
  mac: 'Microphone Folders Permissions',
  'self-reports': 'GitHub token Connect GitHub for reports Issues',
  models: 'Providers Roles Local Usage',
  connections: 'Connectors MCP',
  keys: 'Agents Secrets Requests',
  workspaces: 'Default Sort',
  products: 'Product profile',
  twin: 'Replies Drafts Chat exports',
  growth: 'Metrics Product numbers',
  agents: 'Team',
};

/** Where a search hit is: the pane's title, or a setting's title inside it. */
export const insideTitles = (pane: SettingsPane) => INSIDE[pane.id] ?? '';

/**
 * The panes whose title, or the title of a setting in them, holds every word he typed, in any order and case.
 * Nothing typed: all of them.
 */
export function searchPanes(panes: SettingsPane[], query: string): SettingsPane[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return panes;
  return panes.filter(pane => {
    const text = `${pane.label} ${insideTitles(pane)}`.toLowerCase();
    return words.every(word => text.includes(word));
  });
}

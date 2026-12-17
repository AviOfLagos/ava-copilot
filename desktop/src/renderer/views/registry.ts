import type { LucideIcon } from 'lucide-react';
import type { ComponentType } from 'react';

/**
 * Feature views and settings sections of the Ava window (docs/desktop-port.md). A feature lives in its own folder
 * under views/, registers itself in its `register.ts`, and is imported once in views/register.ts: the shell, the rail
 * and Settings need no edit to gain one.
 */

export interface ViewProps {
  // Shown now (a view keeps its state while hidden, and reads less often)
  active: boolean;
  // Opens another view, e.g. 'chat'
  go: (id: string) => void;
  // Sends words to Ava in the chat, and shows the chat
  ask: (words: string) => void;
  // Starts a new chat with these words (Home's box), on a model of his choice (null: Settings' model), filed in a
  // workspace he chose (null: General; left out: the one chosen in the rail); a window without it uses ask
  startChat?: (words: string, model?: string | null, workspaceId?: string | null) => void;
  // Opens a chat by its id (Home's "Waiting for you": the request is answered there)
  openChat?: (chatId: string) => void;
  // The model Settings gives Ava, and the others of its provider he may pick for one chat
  model?: { name: string; choices: readonly { id: string; label: string }[] } | null;
  // The workspace chosen in the workspace rail (direction B), or null before he picked one
  workspace?: string | null;
}

export interface DesktopView {
  id: string;
  title: string;
  // A Lucide outline icon, as the extension's (icons.tsx draws it)
  icon: LucideIcon;
  // Lower first; the built-ins are Chat 0, Keys 80, Agents 90; Settings is always last
  order: number;
  Component: ComponentType<ViewProps>;
  // How many wait for him here, for the rail's badge (null: none)
  count?: () => number | null;
  // false: reached another way (the workspace rail), not listed in the tree
  inTree?: boolean;
}

export interface SettingsSection {
  id: string;
  title: string;
  // Lower first; Look is 0 and Ava's model 10
  order: number;
  Component: ComponentType;
  // Technical: shown under Advanced, closed until he opens it
  advanced?: boolean;
}

const views = new Map<string, DesktopView>();
const sections = new Map<string, SettingsSection>();
const BUILT_IN = new Set(['chat', 'keys', 'agents', 'settings']);

export function registerView(view: DesktopView): void {
  if (BUILT_IN.has(view.id) || views.has(view.id)) throw new Error(`The view ${view.id} is registered twice.`);
  views.set(view.id, view);
}

export function registerSettingsSection(section: SettingsSection): void {
  if (sections.has(section.id)) throw new Error(`The settings section ${section.id} is registered twice.`);
  sections.set(section.id, section);
}

export const listViews = (): DesktopView[] => [...views.values()].sort((a, b) => a.order - b.order);
export const listSettingsSections = (): SettingsSection[] => [...sections.values()].sort((a, b) => a.order - b.order);

/** Tests only. */
export function clearRegistry(): void {
  views.clear();
  sections.clear();
}

// A page asked to open from outside the window's own clicks (a Mac notification): its detail is the view's id
export const OPEN_VIEW_EVENT = 'ava:open-view';

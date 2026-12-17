/**
 * Chats in workspaces (#418): which chats the list shows, where a new chat is filed, and the names a chat's
 * workspace is shown by. Plain helpers, kept apart from React so they are easy to test.
 */

// 'here': the workspace chosen in the rail; 'general': chats in no workspace; 'all': every chat
export type ChatScope = 'here' | 'general' | 'all';

export interface WorkspaceName {
  id: string;
  name: string;
}

export const GENERAL = 'General';

/**
 * The list's filter for Ava Brain: none for every chat, null for General, an id for a workspace. With no
 * workspace chosen (none exist yet) "here" is every chat, so nothing hides.
 */
export function scopeFilter(scope: ChatScope, workspace: string | null): { workspace?: string | null } {
  if (scope === 'general') return { workspace: null };
  if (scope === 'here' && workspace) return { workspace };
  return {};
}

/** The choices above the list: the chosen workspace, General, every chat. Without workspaces, none. */
export function scopeChoices(current: WorkspaceName | null): { value: ChatScope; label: string }[] {
  if (!current) return [];
  return [
    { value: 'here', label: current.name },
    { value: 'general', label: GENERAL },
    { value: 'all', label: 'All chats' },
  ];
}

/**
 * Where a new chat goes: the workspace he chose for it (Home's chip, null for General), else the one on screen,
 * else General. Ava Brain files it only while it has no message, so this never moves a chat.
 */
export function filingFor(chosen: string | null | undefined, onScreen: string | null): string | null {
  return chosen !== undefined ? chosen : onScreen;
}

/** A chat's workspace by name; one no longer known (deleted in the browser) reads as General. */
export function workspaceLabel(id: string | null, items: WorkspaceName[]): string {
  return (id && items.find(item => item.id === id)?.name) || GENERAL;
}

/** The empty list's line, for the scope he is looking at. */
export function emptyLine(scope: ChatScope, current: WorkspaceName | null, searching: boolean): string {
  if (searching) return 'No chat matches that.';
  if (scope === 'here' && current) return `No chats in ${current.name} yet. A new chat started here is filed here.`;
  if (scope === 'general') return 'No chats in General.';
  return 'Your chats show here.';
}

/** The workspace a chat's picker shows: its own while it still exists, else General (''). */
export function shownWorkspace(id: string | null, items: WorkspaceName[]): string {
  return id && items.some(item => item.id === id) ? id : '';
}

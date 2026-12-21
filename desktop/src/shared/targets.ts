/**
 * Where a Mac notification (or an ava:// link) takes him: the one item that needs him, not just a page. The
 * notification's click and the link go through the same target, so both land on the same card.
 *
 *   ava://inbox/<item id>   the Inbox item, opened, its action button focused
 *   ava://inbox             the Inbox, showing what is unread
 *   ava://tasks/<job id>    Ava's task in Tasks, scrolled to and marked
 *   ava://tasks             Tasks
 *   ava://chat              the chat
 *
 * 'keys' (Ava Keys, where an agent's ask waits for Done or "I can't") is a target of Ava's own notifications only:
 * no ava:// link opens it, so a page cannot put that pane in front of him.
 *
 * Pure: the main process parses links with it and the window opens what it returns.
 */

export type OpenTarget = { view: 'inbox' | 'tasks' | 'chat' | 'keys'; id: string | null };

const VIEWS = new Set<OpenTarget['view']>(['inbox', 'tasks', 'chat', 'keys']);
// What a link may open: never 'keys'
const LINK_VIEWS = new Set<OpenTarget['view']>(['inbox', 'tasks', 'chat']);
// Ids are Ava Brain's own: a few hundred plain characters at most
const ID_MAX = 300;

export function targetUrl(target: OpenTarget): string {
  return `ava://${target.view}${target.id ? `/${encodeURIComponent(target.id)}` : ''}`;
}

/** The target of an ava:// link, or null for anything else (then Ava only opens). */
export function parseTarget(url: string): OpenTarget | null {
  const match = /^ava:\/\/([a-z]+)\/?([^?#]*)/i.exec(url.trim());
  if (!match) return null;
  const view = match[1].toLowerCase() as OpenTarget['view'];
  if (!LINK_VIEWS.has(view)) return null;
  let id: string | null = null;
  if (match[2]) {
    try {
      id = decodeURIComponent(match[2]);
    } catch {
      return { view, id: null };
    }
  }
  if (view === 'chat' || !id || id.length > ID_MAX) return { view, id: null };
  return { view, id };
}

/** Whether something received over IPC or an event is a target (the window checks before it acts on one). */
export function isTarget(value: unknown): value is OpenTarget {
  if (!value || typeof value !== 'object') return false;
  const { view, id } = value as { view?: unknown; id?: unknown };
  return (
    typeof view === 'string' &&
    VIEWS.has(view as OpenTarget['view']) &&
    (view !== 'keys' || id === null) &&
    (id === null || (typeof id === 'string' && id.length > 0 && id.length <= ID_MAX))
  );
}

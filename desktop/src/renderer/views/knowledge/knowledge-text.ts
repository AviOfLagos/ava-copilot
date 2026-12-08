import type { KnowledgeSourceView } from '@protocol';

/**
 * Words of the Knowledge view (docs/desktop-port.md §3, "knowledge"), the extension's own: plain functions, tested.
 */

/** A kind of item as the extension's knowledge base names it. */
export function kindLabel(from: string | null): string {
  switch (from) {
    case 'thread':
      return 'Chat';
    case 'meeting':
      return 'Meeting';
    case 'page':
      return 'Page';
    case 'note':
      return 'Note';
    case 'ai-session':
      return 'AI session';
    case 'ambient':
      return 'Heard';
    case 'file':
      return 'File';
    case 'link':
      return 'Link';
    default:
      return 'Other';
  }
}

// The filter's order: notes first (his own words), then what Ava kept for him
export const KIND_ORDER = ['note', 'file', 'link', 'meeting', 'thread', 'page', 'ai-session', 'ambient', 'other'];

/** The kinds there are, in the filter's order, with how many of each. */
export function kindsOf(counts: Record<string, number>): { from: string; label: string; count: number }[] {
  return Object.entries(counts)
    .filter(([, count]) => count > 0)
    .sort(([a], [b]) => rank(a) - rank(b))
    .map(([from, count]) => ({ from, label: plural(kindLabel(from)), count }));
}

const rank = (from: string) => {
  const index = KIND_ORDER.indexOf(from);
  return index === -1 ? KIND_ORDER.length : index;
};

const plural = (label: string) => (label === 'Other' || label === 'Heard' ? label : `${label}s`);

/** A link he can open: https pages only (the window opens nothing else), never a script or a file on the Mac. */
export function safeUrl(url: string | null): string | null {
  if (!url) return null;
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' ? parsed.href : null;
  } catch {
    return null;
  }
}

/** The words he asks Ava in the chat, about his knowledge base. */
export const askWords = (question: string) => `From my knowledge base: ${question.trim()}`;

const HOME_RE = /^\/Users\/[^/]+/;

/** A source as he would name it: Documents › Ava, a file or folder by its last name, a page by its address. */
export function sourceName(source: Pick<KnowledgeSourceView, 'kind' | 'target' | 'builtin'>): string {
  if (source.builtin) return 'Documents › Ava';
  if (source.kind === 'link') {
    try {
      const url = new URL(source.target);
      return `${url.host}${url.pathname === '/' ? '' : url.pathname}`;
    } catch {
      return source.target;
    }
  }
  const parts = source.target.replace(/\/+$/, '').split('/');
  return parts[parts.length - 1] || source.target;
}

/** Where it is and how it stands, in one line. */
export function sourceLine(
  source: Pick<KnowledgeSourceView, 'kind' | 'target' | 'builtin' | 'state' | 'detail' | 'files' | 'readAt'>,
  now: number,
): string {
  const where = source.kind === 'link' ? 'Web page' : source.target.replace(HOME_RE, '~');
  const state = (() => {
    switch (source.state) {
      case 'reading':
        return 'Reading…';
      case 'missing':
        return source.builtin ? 'Not made yet: make this folder and put files in it' : 'No longer there';
      case 'failed':
        return `Could not read it${source.detail ? `: ${source.detail}` : ''}`;
      default: {
        const count = source.kind === 'folder' ? `${source.files} ${source.files === 1 ? 'file' : 'files'}` : 'Kept';
        const when = source.readAt === null ? '' : ` · read ${ago(now - source.readAt)}`;
        return `${count}${when}${source.detail ? ` · ${source.detail}` : ''}`;
      }
    }
  })();
  return `${where} · ${state}`;
}

const ago = (ms: number) => {
  const minutes = Math.floor(ms / 60_000);
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} h ago`;
  const days = Math.floor(hours / 24);
  return `${days} ${days === 1 ? 'day' : 'days'} ago`;
};

/** A title without the seconds a locale clock put in it ("12/8/2026, 10:31:22 PM" → "12/8/2026, 10:31 PM"). */
export function tidyTitle(title: string): string {
  // Only a clock after a date's comma: "Recording 1:02:03" keeps its seconds
  return title.replace(/(,\s*\d{1,2}:\d{2}):\d{2}\b/g, '$1');
}

/** An ISO date ("2026-12-08" or a full timestamp) as a short day; anything else as it came. */
export function shortDate(date: string, locale?: string): string {
  if (!/^\d{4}-\d{2}-\d{2}/.test(date)) return date;
  const at = new Date(date.length === 10 ? `${date}T12:00:00` : date);
  if (Number.isNaN(at.getTime())) return date;
  return at.toLocaleDateString(locale, { day: 'numeric', month: 'short', year: 'numeric' });
}

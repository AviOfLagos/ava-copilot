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
    default:
      return 'Other';
  }
}

// The filter's order: notes first (his own words), then what Ava kept for him
export const KIND_ORDER = ['note', 'meeting', 'thread', 'page', 'ai-session', 'ambient', 'other'];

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

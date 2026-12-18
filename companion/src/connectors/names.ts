/**
 * Tool names as Ava's model sees them: `<connector>__<tool>` (`nexmail__send_email`), so two servers that both offer
 * `search` never collide. The prefix is made from his name for the connector, once, and kept: renaming it later does
 * not move his tools under the model.
 */

export const SEPARATOR = '__';
const SLUG_MAX = 24;

/** A prefix from a name: lower case letters, digits and single underscores, never `__`. */
export function slugOf(name: string): string {
  const slug = name
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, SLUG_MAX)
    .replace(/_+$/g, '');
  if (!slug) return 'server';
  return /^[a-z]/.test(slug) ? slug : `s${slug}`.slice(0, SLUG_MAX).replace(/_+$/, '');
}

/** A prefix no other connector has: `nexmail`, then `nexmail_2`. */
export function uniqueSlug(name: string, taken: Iterable<string>): string {
  const used = new Set(taken);
  const base = slugOf(name);
  if (!used.has(base)) return base;
  for (let n = 2; ; n++) {
    const candidate = `${base.slice(0, SLUG_MAX - String(n).length - 1).replace(/_+$/, '')}_${n}`;
    if (!used.has(candidate)) return candidate;
  }
}

export const qualify = (slug: string, tool: string) => `${slug}${SEPARATOR}${tool}`;

/** `nexmail__send_email` → { slug: 'nexmail', tool: 'send_email' }; a prefix never holds `__`, so the first one splits. */
export function unqualify(name: string): { slug: string; tool: string } | null {
  const at = name.indexOf(SEPARATOR);
  if (at <= 0 || at + SEPARATOR.length >= name.length) return null;
  return { slug: name.slice(0, at), tool: name.slice(at + SEPARATOR.length) };
}

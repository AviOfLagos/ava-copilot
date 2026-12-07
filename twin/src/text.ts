import { createHash } from 'node:crypto';

/**
 * Plain text helpers every part shares: folding, tokens, emoji, identifiers and name similarity. No model, no
 * dependency.
 */

export const EMOJI = /\p{Extended_Pictographic}(?:️|‍\p{Extended_Pictographic}|[\u{1F3FB}-\u{1F3FF}])*/gu;

// Left-to-right marks, zero-width characters and the like that exports sprinkle into lines
const INVISIBLE = /[\u200b\u200c\u200e\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g;

export const stripInvisible = (text: string) => text.replace(INVISIBLE, '');

/** Lower case, no accents, compatibility forms folded: for comparing, never for showing. */
export function fold(text: string): string {
  return stripInvisible(text).normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase();
}

/** Word tokens, lower-cased: letters and digits, with inner apostrophes kept ("don't", "i'll"). */
export function words(text: string): string[] {
  return fold(text).match(/[\p{L}\p{N}]+(?:['’][\p{L}]+)*/gu) ?? [];
}

export const emojiOf = (text: string): string[] => text.match(EMOJI) ?? [];

/** Character trigrams of the folded text, spaces collapsed. */
export function trigrams(text: string): Set<string> {
  const flat = ` ${fold(text).replace(/\s+/g, ' ').trim()} `;
  const grams = new Set<string>();
  for (let index = 0; index + 3 <= flat.length; index += 1) grams.add(flat.slice(index, index + 3));
  return grams;
}

/** Sørensen–Dice overlap of two sets, 0..1. */
export function dice(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  let shared = 0;
  const [small, large] = a.size < b.size ? [a, b] : [b, a];
  for (const item of small) if (large.has(item)) shared += 1;
  return (2 * shared) / (a.size + b.size);
}

/** The same words, whatever the capitals, spaces, emoji or end punctuation: "Ok." and "ok" are one reply. */
export function sameWords(text: string): string {
  return fold(text)
    .replace(EMOJI, '')
    .replace(/[^\p{L}\p{N}\s']/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export const shortHash = (text: string) => createHash('sha1').update(text).digest('hex').slice(0, 16);

/**
 * A phone number as `+<digits>`, or null when it is not one. A number written the local way ("0803…") takes
 * `dialCode` ("234"); without one it is kept as written, so it still matches itself.
 */
export function normalizePhone(raw: string, dialCode?: string | null): string | null {
  const cleaned = stripInvisible(raw).trim();
  if (!/^[+\d(][\d\s().\-–]*$/.test(cleaned)) return null;
  let digits = cleaned.replace(/\D/g, '');
  if (digits.length < 7 || digits.length > 15) return null;
  if (cleaned.startsWith('+')) return `+${digits}`;
  if (digits.startsWith('00')) return `+${digits.slice(2)}`;
  if (digits.startsWith('0')) {
    if (!dialCode) return digits;
    digits = digits.slice(1);
    return `+${dialCode}${digits}`;
  }
  // Written in full without the plus, as WhatsApp's own lists sometimes do
  if (dialCode && digits.startsWith(dialCode) && digits.length >= dialCode.length + 8) return `+${digits}`;
  return digits.length >= 11 ? `+${digits}` : digits;
}

export function normalizeEmail(raw: string): string | null {
  const email = stripInvisible(raw).trim().toLowerCase();
  return /^[^\s@]+@[^\s@]+\.[a-z]{2,}$/.test(email) ? email : null;
}

// Path words that are a page of the site, not somebody's profile
const NOT_A_PROFILE = new Set([
  'about',
  'accounts',
  'add',
  'ads',
  'bookmarks',
  'browse',
  'business',
  'channel',
  'communities',
  'company',
  'compose',
  'developers',
  'dialog',
  'direct',
  'discover',
  'download',
  'events',
  'explore',
  'feed',
  'followers',
  'following',
  'foryou',
  'friends',
  'gaming',
  'groups',
  'hashtag',
  'help',
  'home',
  'i',
  'in',
  'intent',
  'jobs',
  'joinchat',
  'learning',
  'legal',
  'lists',
  'live',
  'login',
  'maps',
  'marketplace',
  'me',
  'messages',
  'messaging',
  'music',
  'mynetwork',
  'notifications',
  'p',
  'pages',
  'people',
  'pg',
  'photo',
  'photos',
  'policies',
  'premium',
  'privacy',
  'profile',
  'pub',
  'public',
  'reel',
  'reels',
  's',
  'school',
  'search',
  'send',
  'settings',
  'share',
  'sharer',
  'shop',
  'showcase',
  'signup',
  'status',
  'store',
  'stories',
  'tag',
  'terms',
  'title',
  'tv',
  'upload',
  'user',
  'video',
  'videos',
  'watch',
  'web',
]);
// Query keys that only say where a link was shared from
const TRACKING = /^(?:igshid|igsh|hl|lang|ref|ref_src|s|t|utm_[a-z]+)$/i;
// Where a site keeps profiles under a word: linkedin.com/in/<name>, snapchat.com/add/<name>
const PROFILE_PREFIX = new Set(['in', 'add', 'u', 'user']);

/**
 * The username in a profile address, or null when the address is not plainly one profile: a page of the site
 * ("/browse", "/profile.php?id=…"), a deeper path, or a query that is more than a share tag. Two contact cards that
 * both link such a page must not come out as one account.
 */
export function usernameFromUrl(raw: string): string | null {
  let url: URL;
  try {
    url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `https://${raw}`);
  } catch {
    return null;
  }
  if (!/^https?:$/.test(url.protocol) || !url.hostname.includes('.')) return null;
  for (const key of url.searchParams.keys()) if (!TRACKING.test(key)) return null;
  const parts = url.pathname.split('/').filter(Boolean);
  if (parts.length === 2 && PROFILE_PREFIX.has(parts[0].toLowerCase())) parts.shift();
  if (parts.length !== 1) return null;
  const name = parts[0].replace(/^@/, '').toLowerCase();
  if (NOT_A_PROFILE.has(name) || /\.(?:php|html?|aspx?|jsp)$/.test(name)) return null;
  return /^[a-z0-9._-]{2,40}$/.test(name) ? name : null;
}

/** A username without its @ or its profile address, lower-cased; null when it could not be one. */
export function normalizeUsername(raw: string): string | null {
  const written = stripInvisible(raw).trim();
  if (/[/:?]/.test(written)) return usernameFromUrl(written);
  const value = written.replace(/^@/, '').toLowerCase();
  return /^[a-z0-9._-]{2,40}$/.test(value) ? value : null;
}

/** A name's tokens for comparing: folded, no punctuation or emoji, titles dropped. */
const TITLES = new Set(['mr', 'mrs', 'ms', 'miss', 'dr', 'prof', 'engr', 'chief', 'pastor', 'alhaji', 'alhaja']);
export function nameTokens(name: string): string[] {
  return fold(name)
    .replace(EMOJI, ' ')
    .split(/[^\p{L}\p{N}]+/u)
    .filter(token => token.length > 0 && !TITLES.has(token));
}

export const nameKey = (name: string) => nameTokens(name).join(' ');

/** Jaro–Winkler similarity, 0..1. */
export function jaroWinkler(a: string, b: string): number {
  if (a === b) return a.length ? 1 : 0;
  if (!a.length || !b.length) return 0;
  const reach = Math.max(0, Math.floor(Math.max(a.length, b.length) / 2) - 1);
  const aHit = new Array<boolean>(a.length).fill(false);
  const bHit = new Array<boolean>(b.length).fill(false);
  let matches = 0;
  for (let i = 0; i < a.length; i += 1) {
    const from = Math.max(0, i - reach);
    const to = Math.min(b.length - 1, i + reach);
    for (let j = from; j <= to; j += 1) {
      if (bHit[j] || a[i] !== b[j]) continue;
      aHit[i] = true;
      bHit[j] = true;
      matches += 1;
      break;
    }
  }
  if (!matches) return 0;
  let swaps = 0;
  let cursor = 0;
  for (let i = 0; i < a.length; i += 1) {
    if (!aHit[i]) continue;
    while (!bHit[cursor]) cursor += 1;
    if (a[i] !== b[cursor]) swaps += 1;
    cursor += 1;
  }
  const jaro = (matches / a.length + matches / b.length + (matches - swaps / 2) / matches) / 3;
  let prefix = 0;
  while (prefix < 4 && prefix < a.length && prefix < b.length && a[prefix] === b[prefix]) prefix += 1;
  return jaro + prefix * 0.1 * (1 - jaro);
}

/** Levenshtein distance over words, for "how much did he change the draft". */
export function wordEditDistance(a: string, b: string): number {
  const left = words(a);
  const right = words(b);
  if (!left.length) return right.length;
  if (!right.length) return left.length;
  let previous = Array.from({ length: right.length + 1 }, (_, index) => index);
  for (let i = 1; i <= left.length; i += 1) {
    const current = [i];
    for (let j = 1; j <= right.length; j += 1) {
      current[j] = Math.min(
        previous[j] + 1,
        current[j - 1] + 1,
        previous[j - 1] + (left[i - 1] === right[j - 1] ? 0 : 1),
      );
    }
    previous = current;
  }
  return previous[right.length];
}

export function median(values: number[]): number | null {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

export function quantile(values: number[], q: number): number | null {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))];
}

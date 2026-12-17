import type { AccountPlatform } from '@extension/storage';

/**
 * The account check before acting (#43, docs/team-plan.md §3). Before anything that sends, posts or publishes on X,
 * LinkedIn, Instagram, YouTube, Gmail, Calendar or Slack, the gate reads which account is signed in and compares it
 * with the workspace's account for that site. Another account, or none, stops the step with "Sign in as …, then
 * press Continue"; an account it cannot read is the user's to confirm once per task and site. Plain code, no model:
 * the account-switching skill still says how to switch, but nothing goes out under the wrong account if it is not
 * followed.
 */

// The sites the check covers; Google covers Gmail and Calendar (and the other Google pages a task may post from)
export type AccountSite = Extract<AccountPlatform, 'x' | 'linkedin' | 'instagram' | 'youtube' | 'google' | 'slack'>;

export const SITE_NAMES: Record<AccountSite, string> = {
  x: 'X',
  linkedin: 'LinkedIn',
  instagram: 'Instagram',
  youtube: 'YouTube',
  google: 'Google',
  slack: 'Slack',
};

/** The site a page belongs to, for the account check, or null when the check does not cover it. */
export function accountSiteOf(url: string): AccountSite | null {
  let host: string;
  try {
    host = new URL(url).hostname.toLowerCase();
  } catch {
    return null;
  }
  const is = (domain: string) => host === domain || host.endsWith(`.${domain}`);
  if (is('x.com') || is('twitter.com')) return 'x';
  if (is('linkedin.com')) return 'linkedin';
  if (is('instagram.com')) return 'instagram';
  if (is('youtube.com')) return 'youtube';
  if (is('slack.com')) return 'slack';
  // Every Google page but the sign-in pages themselves: Gmail, Calendar, Meet, Drive, Docs…
  if (is('google.com') && host !== 'accounts.google.com') return 'google';
  return null;
}

/** What the page shows about who is signed in, read as text by `readAccountRaw`. */
export interface AccountRaw {
  // The page's address (the path and subdomain name a company page or a Slack workspace)
  url: string;
  // Texts and labels where the site shows the signed-in account
  labels: string[];
  // The page shows a sign-in form or link instead of an account
  signedOut: boolean;
  // Fingerprints of labels too long to read whole: what the page shows is not fully known, and a confirmation given
  // for this page holds only while these same labels show
  dropped?: string;
}

/**
 * Runs in the page from its source text (see probes.ts): it must not use anything from outside itself. Collects the
 * texts each site shows its signed-in account in; ./account.ts reads them.
 */
export function readAccountRaw(site: string): AccountRaw {
  const long: string[] = [];
  // FNV-1a, written out here because this runs in the page
  const fingerprint = (text: string): string => {
    let hash = 0x811c9dc5;
    for (let i = 0; i < text.length; i++) hash = Math.imul(hash ^ text.charCodeAt(i), 0x01000193);
    return `${text.length}:${(hash >>> 0).toString(16)}`;
  };
  const texts = (selector: string, attribute?: string): string[] =>
    Array.from(document.querySelectorAll(selector))
      .slice(0, 5)
      .map(element => (attribute ? element.getAttribute(attribute) : element.textContent) ?? '')
      .map(text => text.replace(/\s+/g, ' ').trim())
      .map(text => {
        if (text.length > 300) long.push(fingerprint(text));
        return text;
      })
      // A label too long to be an account name is dropped, never cut: a cut one could lose the name it ends with and
      // match the wanted one. With nothing readable the gate asks or stops, it never passes.
      .filter(text => text.length > 0 && text.length <= 300);
  const any = (selector: string) => document.querySelector(selector) !== null;
  let labels: string[] = [];
  let signedOut = false;
  if (site === 'google') {
    // Only the account button: an address elsewhere on the page (an email in the inbox) says nothing
    labels = texts('a[aria-label^="Google Account"], [role="button"][aria-label^="Google Account"]', 'aria-label');
    // A "Sign in" link counts only where no account button shows (a signed-in page may link to sign-in too)
    signedOut = (labels.length === 0 && any('a[href*="ServiceLogin"]')) || location.hostname === 'accounts.google.com';
  } else if (site === 'x') {
    labels = texts('[data-testid="SideNav_AccountSwitcher_Button"]');
    signedOut = any('[data-testid="loginButton"]') || any('a[href="/login"]');
  } else if (site === 'linkedin') {
    labels = [
      ...texts('img.global-nav__me-photo', 'alt'),
      ...texts('.share-box-feed-entry__closed-share-box .feed-identity-module__actor-meta a'),
      ...texts('.org-page-navigation__title, .org-top-card-summary__title'),
    ];
    signedOut = any('form.login__form') || any('a[href*="/login"][data-tracking-control-name*="nav"]');
  } else if (site === 'instagram') {
    // The own avatar in the side navigation, not the stories or posts of others
    labels = texts('nav img[alt$="profile picture"], [role="navigation"] img[alt$="profile picture"]', 'alt');
    signedOut = any('input[name="username"][type="text"]') || any('a[href="/accounts/login/"]');
  } else if (site === 'youtube') {
    labels = [...texts('#entity-name'), ...texts('#channel-handle'), ...texts('ytd-active-account-header-renderer')];
    signedOut = any('ytd-button-renderer a[href*="ServiceLogin"]') || any('a[aria-label="Sign in"]');
  } else if (site === 'slack') {
    labels = texts('[data-qa="team-menu-trigger"], .p-ia4_home_header_menu__team_name');
    signedOut = location.pathname.startsWith('/signin');
  }
  return { url: location.href, labels, signedOut, dropped: long.join(',') };
}

const EMAIL = /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g;
const HANDLE = /@([A-Za-z0-9_.]{1,30})/g;

// Sites whose signed-in account is a handle or an email, read exactly
const EXACT_SITES = new Set<AccountSite>(['x', 'instagram', 'google']);

/** An account as compared: lowercase, no leading @, spaces collapsed. */
export function normalizeAccount(text: string): string {
  return text.trim().toLowerCase().replace(/^@/, '').replace(/\s+/g, ' ');
}

/** The accounts the page shows as signed in, normalized; empty when none could be read. */
export function accountsShown(site: AccountSite, raw: AccountRaw): string[] {
  const found = new Set<string>();
  const add = (value: string | undefined) => value && found.add(normalizeAccount(value));
  let url: URL | null = null;
  try {
    url = new URL(raw.url);
  } catch {
    url = null;
  }
  for (const label of raw.labels) {
    if (site === 'google') {
      for (const match of label.matchAll(EMAIL)) add(match[0]);
    } else if (site === 'x' || site === 'instagram') {
      // The handle comes last in the label ("Display name @handle"); an @ in the display name is not an account
      const handle = [...label.matchAll(HANDLE)].at(-1)?.[1];
      if (handle) add(handle);
      // Instagram's picture says "<username>'s profile picture"
      else if (site === 'instagram') add(label.replace(/['’]s profile picture$/i, ''));
    } else if (site === 'youtube') {
      const handle = [...label.matchAll(HANDLE)].at(-1)?.[1];
      add(handle ?? label);
    } else {
      // LinkedIn names (a person, or a company page), Slack workspace names
      add(label.replace(/^photo of /i, ''));
    }
  }
  if (url && site === 'linkedin') {
    // Posting as a company page happens on the page's own admin pages: its slug is the account
    const page = url.pathname.match(/^\/company\/([^/]+)\/admin/);
    if (page) add(page[1]);
  }
  if (url && site === 'slack') {
    const workspace = url.hostname.match(/^([^.]+)\.slack\.com$/);
    if (workspace && workspace[1] !== 'app') add(workspace[1]);
  }
  return [...found];
}

export type AccountVerdict =
  // The workspace's account is signed in, or the workspace sets none for this site
  | { state: 'ok' }
  // No one is signed in
  | { state: 'signed_out' }
  // Someone else is
  | { state: 'other'; shown: string }
  // The page did not say who is signed in, or showed a name that may be the same account written another way
  // (unreadable: fingerprints of labels too long to read, so a confirmation is tied to them)
  | { state: 'unknown'; shown?: string; unreadable?: string };

/** Whether the step may go on under the account the page shows. */
export function accountVerdict(
  site: AccountSite,
  expected: string | undefined,
  raw: AccountRaw | null,
): AccountVerdict {
  const want = normalizeAccount(expected ?? '');
  if (!want) return { state: 'ok' };
  if (!raw) return { state: 'unknown' };
  const shown = accountsShown(site, raw);
  // A Slack account may be the workspace's address ("acme.slack.com") or its name
  const wanted = site === 'slack' ? [want, want.replace(/\.slack\.com$/, '')] : [want];
  // A sign-in form on the page wins over anything it seemed to show
  if (raw.signedOut) return { state: 'signed_out' };
  // A dropped label may have shown another account: it never turns a refusal into a question, and never lets what is
  // left pass (the user checks that page, for those same labels)
  const unsure: AccountVerdict = raw.dropped ? { state: 'unknown', unreadable: raw.dropped } : { state: 'ok' };
  if (!shown.length) return raw.dropped ? unsure : { state: 'unknown' };
  // Every identity the page shows must be the workspace's: a second one (a name with an @ in it, another avatar) is
  // the wrong account, never a pass. The one pair allowed is LinkedIn's person and the company page whose admin
  // pages they are on (only the page's admins reach those).
  const others = shown.filter(account => !wanted.includes(account));
  if (!others.length) return unsure;
  let path = '';
  try {
    path = new URL(raw.url).pathname;
  } catch {
    path = '';
  }
  const adminOf = path.match(/^\/company\/([^/]+)\/admin/)?.[1];
  const linkedinPage =
    site === 'linkedin' &&
    others.length === 1 &&
    shown.length === 2 &&
    !!adminOf &&
    wanted.includes(normalizeAccount(adminOf));
  if (linkedinPage) return unsure;
  // Only a handle or an email is exact enough to refuse on. A LinkedIn name or company page, a YouTube channel name
  // or handle, a Slack workspace's display name may be written another way than the workspace has it: the user
  // checks it once on that page, so a right account is never refused forever.
  if (!EXACT_SITES.has(site)) {
    return { state: 'unknown', shown: others.join(', '), ...(raw.dropped ? { unreadable: raw.dropped } : {}) };
  }
  return { state: 'other', shown: others.join(', ') };
}

/** The account as the user wrote it, for a sentence: a handle keeps its @. */
export function accountName(site: AccountSite, account: string): string {
  const trimmed = account.trim();
  return (site === 'x' || site === 'instagram') && !trimmed.startsWith('@') ? `@${trimmed}` : trimmed;
}

/**
 * Posting to several accounts in one task (#43, step 4): the first goes as usual, and each later commit under
 * another account waits for the user's click whatever Auto mode or a saved rule says, so they see the first before
 * the rest go out. Kept in session storage per task, so it outlives a restart of the service worker.
 */
const committedKey = (taskId: string) => `account-commits:${taskId}`;

async function committedAs(taskId: string): Promise<string[]> {
  const key = committedKey(taskId);
  const stored = ((await chrome.storage.session?.get(key).catch(() => ({}))) as Record<string, unknown> | undefined)?.[
    key
  ];
  return Array.isArray(stored) ? stored.filter((item): item is string => typeof item === 'string') : [];
}

export async function otherAccountCommitted(taskId: string, key: string): Promise<boolean> {
  return (await committedAs(taskId)).some(other => other !== key);
}

export async function noteCommittedAs(taskId: string, key: string): Promise<void> {
  const seen = await committedAs(taskId);
  if (seen.includes(key)) return;
  await chrome.storage.session?.set({ [committedKey(taskId)]: [...seen, key] }).catch(() => undefined);
}

// "I checked it myself": the user confirmed an account the page did not show, once per task, site and account. In
// memory: after a restart the user is asked again, which is the safe side.
const confirmedUnknown = new Set<string>();

/** Scoped to the page: a later page that cannot be read either is asked about again. */
export function confirmKey(
  taskId: string,
  site: AccountSite,
  account: string,
  url: string,
  // The name the page showed, if any: another name on the same page is asked about again
  shown = '',
): string {
  let page = url;
  try {
    const parsed = new URL(url);
    page = `${parsed.host}${parsed.pathname}`;
  } catch {
    // An address that does not parse is kept whole
  }
  // A JSON list, so no part (page text included) can run into the next; every part whole
  return JSON.stringify([taskId, site, normalizeAccount(account), page, shown]);
}

export function wasConfirmed(key: string): boolean {
  return confirmedUnknown.has(key);
}

export function markConfirmed(key: string): void {
  confirmedUnknown.add(key);
}

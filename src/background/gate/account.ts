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
}

/**
 * Runs in the page from its source text (see probes.ts): it must not use anything from outside itself. Collects the
 * texts each site shows its signed-in account in; ./account.ts reads them.
 */
export function readAccountRaw(site: string): AccountRaw {
  const texts = (selector: string, attribute?: string): string[] =>
    Array.from(document.querySelectorAll(selector))
      .slice(0, 5)
      .map(element => (attribute ? element.getAttribute(attribute) : element.textContent) ?? '')
      .map(text => text.replace(/\s+/g, ' ').trim())
      .filter(Boolean);
  const any = (selector: string) => document.querySelector(selector) !== null;
  let labels: string[] = [];
  let signedOut = false;
  if (site === 'google') {
    // Only the account button: an address elsewhere on the page (an email in the inbox) says nothing
    labels = texts('a[aria-label^="Google Account"], [role="button"][aria-label^="Google Account"]', 'aria-label');
    signedOut = any('a[href*="ServiceLogin"]') || location.hostname === 'accounts.google.com';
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
  return { url: location.href, labels, signedOut };
}

const EMAIL = /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g;
const HANDLE = /@([A-Za-z0-9_.]{1,30})/g;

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
      const handles = [...label.matchAll(HANDLE)].map(match => match[1]);
      if (handles.length) handles.forEach(add);
      // Instagram's picture says "<username>'s profile picture"
      else if (site === 'instagram') add(label.replace(/['’]s profile picture$/i, ''));
    } else if (site === 'youtube') {
      const handles = [...label.matchAll(HANDLE)].map(match => match[1]);
      if (handles.length) handles.forEach(add);
      else add(label);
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
  // The page did not say who is signed in
  | { state: 'unknown' };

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
  if (!shown.length) return { state: 'unknown' };
  // One identity shown: it must be the workspace's. Several (a person and the company page whose admin page it is
  // on, on LinkedIn, is the one expected pair): the workspace's must be among them, anywhere else the page is unclear
  if (shown.length === 1)
    return shown[0] && wanted.includes(shown[0]) ? { state: 'ok' } : { state: 'other', shown: shown[0] };
  const pageOk = site === 'linkedin' && shown.some(account => wanted.includes(account));
  return pageOk ? { state: 'ok' } : { state: 'unknown' };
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

export const confirmKey = (taskId: string, site: AccountSite, account: string) =>
  `${taskId}|${site}|${normalizeAccount(account)}`;

export function wasConfirmed(key: string): boolean {
  return confirmedUnknown.has(key);
}

export function markConfirmed(key: string): void {
  confirmedUnknown.add(key);
}

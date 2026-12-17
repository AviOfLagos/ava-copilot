import { fail } from '../errors';

/**
 * Ava's own reports to her repo (docs/self-reports.md), through GitHub's REST API with her own fine-grained token:
 * Issues read and write on this one repository, nothing else. Never his gh login, never a token of his.
 */

export const REPORTS_REPO = 'AviOfLagos/ava-copilot';
// Where the token lives: the Keychain, through Ava Brain's key store
export const GITHUB_TOKEN_REF = 'GITHUB_ISSUES_TOKEN';
export const FROM_AVA_LABEL = 'from-ava';

export interface Issue {
  number: number;
  // GitHub's numeric id, which sub-issues are linked by
  id: number;
  title: string;
  body: string;
  state: 'open' | 'closed';
  closedAt: number | null;
  labels: string[];
  url: string;
}

/** What Ava does to issues. Tests give a stub; the app gives `gitHubIssues`. */
export interface IssuesClient {
  // Issues (open, or closed at any time: the caller keeps the recent ones) whose words match
  search(words: string[]): Promise<Issue[]>;
  get(number: number): Promise<Issue | null>;
  create(input: { title: string; body: string; labels: string[] }): Promise<Issue>;
  comment(number: number, body: string): Promise<void>;
  update(number: number, input: { body?: string; labels?: string[] }): Promise<void>;
  addSubIssue(parent: number, childId: number): Promise<void>;
}

const API = 'https://api.github.com';
const TIMEOUT_MS = 20_000;

interface RawIssue {
  number: number;
  id: number;
  title: string;
  body?: string | null;
  state: string;
  closed_at?: string | null;
  labels?: (string | { name?: string })[];
  html_url: string;
  pull_request?: unknown;
}

const toIssue = (raw: RawIssue): Issue => ({
  number: raw.number,
  id: raw.id,
  title: raw.title,
  body: raw.body ?? '',
  state: raw.state === 'closed' ? 'closed' : 'open',
  closedAt: raw.closed_at ? Date.parse(raw.closed_at) : null,
  labels: (raw.labels ?? []).map(label => (typeof label === 'string' ? label : (label.name ?? ''))).filter(Boolean),
  url: raw.html_url,
});

/** GitHub's issues for one repo, with a token read when needed (so a token saved later is used at once). */
export function gitHubIssues(deps: { token: () => Promise<string | null>; fetch: typeof fetch; repo?: string }) {
  const repo = deps.repo ?? REPORTS_REPO;
  const call = async <T>(method: string, path: string, body?: unknown): Promise<T> => {
    const token = await deps.token();
    if (!token) fail('unavailable', 'GitHub for reports is not connected.');
    const response = await deps.fetch(`${API}${path}`, {
      method,
      headers: {
        Accept: 'application/vnd.github+json',
        Authorization: `Bearer ${token}`,
        'X-GitHub-Api-Version': '2022-11-28',
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (response.status === 401) fail('auth', 'GitHub refused Ava’s token: connect GitHub for reports again.');
    // A secondary rate limit may come as a bare 403: its message says so
    const said =
      response.status === 403
        ? await response
            .clone()
            .text()
            .catch(() => '')
        : '';
    const limited =
      response.status === 429 ||
      (response.status === 403 &&
        (response.headers.get('x-ratelimit-remaining') === '0' ||
          response.headers.has('retry-after') ||
          /rate limit/i.test(said)));
    if (limited) fail('rate_limit', 'GitHub is limiting Ava’s reports just now.');
    if (response.status === 403)
      fail('forbidden', 'GitHub refused: Ava’s token needs Issues read and write on her repo.');
    if (response.status === 404) fail('not_found', 'GitHub could not find that.');
    if (!response.ok) fail('unavailable', `GitHub answered ${response.status}.`);
    return (response.status === 204 ? undefined : await response.json()) as T;
  };
  const client: IssuesClient = {
    async search(words) {
      const terms = words
        .filter(word => /^[\p{L}\p{N}-]{3,30}$/u.test(word))
        .slice(0, 8)
        .join(' ');
      if (!terms) return [];
      const q = encodeURIComponent(`repo:${repo} is:issue label:${FROM_AVA_LABEL} ${terms}`);
      const found = await call<{ items: RawIssue[] }>('GET', `/search/issues?q=${q}&per_page=20`);
      return found.items.filter(item => !item.pull_request).map(toIssue);
    },
    async get(number) {
      try {
        return toIssue(await call<RawIssue>('GET', `/repos/${repo}/issues/${number}`));
      } catch (error) {
        if ((error as { kind?: string }).kind === 'not_found') return null;
        throw error;
      }
    },
    async create(input) {
      return toIssue(await call<RawIssue>('POST', `/repos/${repo}/issues`, input));
    },
    async comment(number, body) {
      await call('POST', `/repos/${repo}/issues/${number}/comments`, { body });
    },
    async update(number, input) {
      await call('PATCH', `/repos/${repo}/issues/${number}`, input);
    },
    async addSubIssue(parent, childId) {
      await call('POST', `/repos/${repo}/issues/${parent}/sub_issues`, { sub_issue_id: childId });
    },
  };
  return client;
}

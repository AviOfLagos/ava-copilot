import type { AudienceAccount, AudiencePlatform, TargetProfile } from '@extension/storage';

/**
 * The target profile: cleaned from what the model or he wrote, and the score an account gets against it. Scoring is
 * plain code so the same person always gets the same score and he can see why ("recruiter", "yc").
 */

export const PROFILE_LIST_MAX = 20;
export const PROFILE_WORD_MAX = 60;
// A score this high or more is worth engaging; below it, the account stays in the queue unplanned
export const SCORE_THRESHOLD = 3;

const cleanWord = (word: unknown): string =>
  typeof word === 'string'
    ? word
        .toLowerCase()
        .replace(/[\p{Cc}<>]/gu, ' ')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, PROFILE_WORD_MAX)
    : '';

function cleanList(list: unknown): string[] {
  if (!Array.isArray(list)) return [];
  const out: string[] = [];
  for (const item of list) {
    const word = cleanWord(item);
    if (word && !out.includes(word)) out.push(word);
    if (out.length >= PROFILE_LIST_MAX) break;
  }
  return out;
}

export function cleanProfile(raw: Partial<Record<keyof TargetProfile, unknown>> | null | undefined): TargetProfile {
  return {
    roles: cleanList(raw?.roles),
    orgs: cleanList(raw?.orgs),
    signals: cleanList(raw?.signals),
    exclude: cleanList(raw?.exclude),
    searches: cleanList(raw?.searches),
  };
}

export const isEmptyTarget = (profile: TargetProfile): boolean =>
  !profile.roles.length && !profile.orgs.length && !profile.signals.length;

const escape = (word: string) => word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
// Whole words only ("pm" must not match "npm"), plural allowed ("founders", "PMs")
const mentions = (text: string, word: string) =>
  new RegExp(`(^|[^a-z0-9])${escape(word)}s?($|[^a-z0-9])`, 'i').test(text);

/** Common short forms, so "PM" in a bio counts as "product manager". */
const ALIASES: Record<string, string[]> = {
  'product manager': ['pm', 'product lead', 'head of product'],
  'technical program manager': ['tpm'],
  founder: ['co-founder', 'cofounder', 'ceo'],
  recruiter: ['talent', 'recruiting', 'hiring manager', 'talent partner'],
  'y combinator': ['yc', 'ycombinator'],
};
const forms = (word: string): string[] => [word, ...(ALIASES[word] ?? [])];

export interface Score {
  score: number;
  reasons: string[];
  excluded: boolean;
}

/**
 * How well an account fits: a role counts 2, an organisation 2, a signal 1, each once. An excluded word anywhere
 * makes it 0 and `excluded`. Reads the name and the bio only, as plain text.
 */
export function scoreAccount(profile: TargetProfile, account: Pick<AudienceAccount, 'name' | 'bio'>): Score {
  const text = `${account.name} \n ${account.bio}`.toLowerCase();
  const hit = profile.exclude.find(word => mentions(text, word));
  if (hit) return { score: 0, reasons: [`not: ${hit}`], excluded: true };
  let score = 0;
  const reasons: string[] = [];
  const add = (list: string[], weight: number) => {
    for (const word of list) {
      if (forms(word).some(form => mentions(text, form))) {
        score += weight;
        reasons.push(word);
      }
    }
  };
  add(profile.roles, 2);
  add(profile.orgs, 2);
  add(profile.signals, 1);
  return { score, reasons: reasons.slice(0, 8), excluded: false };
}

/** A handle as kept: lower-case, no @, only the characters a handle may have. Empty when it is not one. */
export function cleanHandle(platform: AudiencePlatform, raw: string): string {
  const handle = raw.trim().replace(/^@/, '').toLowerCase();
  if (platform === 'x') return /^[a-z0-9_]{1,15}$/.test(handle) ? handle : '';
  return /^[a-z0-9-]{3,100}$/.test(handle) ? handle : '';
}

export const accountKey = (platform: AudiencePlatform, handle: string) => `${platform}:${handle}`;

/** The profile page of a handle. */
export function profileUrl(platform: AudiencePlatform, handle: string): string {
  return platform === 'x' ? `https://x.com/${handle}` : `https://www.linkedin.com/in/${handle}/`;
}

/** The handle in a profile address he pasted (x.com/name, linkedin.com/in/name), or null. */
export function handleFromUrl(url: string): { platform: AudiencePlatform; handle: string } | null {
  let parsed: URL;
  try {
    parsed = new URL(url.trim());
  } catch {
    return null;
  }
  const host = parsed.hostname.toLowerCase().replace(/^www\./, '');
  const parts = parsed.pathname.split('/').filter(Boolean);
  if ((host === 'x.com' || host === 'twitter.com') && parts.length >= 1) {
    const handle = cleanHandle('x', parts[0]!);
    return handle ? { platform: 'x', handle } : null;
  }
  if (host === 'linkedin.com' && parts[0] === 'in' && parts[1]) {
    const handle = cleanHandle('linkedin', decodeURIComponent(parts[1]));
    return handle ? { platform: 'linkedin', handle } : null;
  }
  return null;
}

/**
 * A first profile from his words without a model: the known roles and organisations named in them, the rest as
 * signals. Used when no model can be reached; the model's version replaces it when there is one.
 */
export function profileFromWordsPlain(words: string): TargetProfile {
  const text = words.toLowerCase();
  const roles = [
    'founder',
    'product manager',
    'technical program manager',
    'recruiter',
    'engineer',
    'designer',
    'cto',
  ].filter(role => forms(role).some(form => mentions(text, form)));
  const orgs = ['y combinator', 'wellfound', 'techstars', 'a16z'].filter(org =>
    forms(org).some(form => mentions(text, form)),
  );
  return cleanProfile({
    roles,
    orgs,
    signals: [],
    exclude: [],
    searches: roles.flatMap(role => (orgs.length ? orgs.map(org => `${org} ${role}`) : [role])).slice(0, 6),
  });
}

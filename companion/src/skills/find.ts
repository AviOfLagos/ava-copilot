import { AppError } from '@extension/shared';
import { parseSkill } from '../../../src/storage/lib/skills/parse';
import { stripInvisible } from '../../../src/storage/lib/skills/external';
import { meaningWords } from '../../../src/storage/lib/skills/similar';
import type { Fetcher } from '../../../src/background/skills/fetch';

/**
 * Finding a skill online for "find me a skill that…" (docs/skills.md). Only these places are searched: collections
 * kept by people Ava trusts (read whole, every SKILL.md in them), then public GitHub repositories that say they hold
 * agent skills, marked as community-made. Nothing found is installed here: every result goes through his click on a
 * card that shows what it says. GitHub is read without signing in, as anyone would read it.
 */

export interface TrustedSkillSource {
  owner: string;
  repo: string;
  label: string;
}

/** Collections whose skills are offered first. Adding one here is a code change, reviewed like any other. */
export const TRUSTED_SKILL_SOURCES: readonly TrustedSkillSource[] = [
  { owner: 'anthropics', repo: 'skills', label: 'Anthropic’s skills collection' },
];

export interface FoundSkill {
  name: string;
  description: string;
  // Where it is: a GitHub folder (a curated skill) or a repository (a community one, which may hold several)
  url: string;
  source: string;
  trust: 'curated' | 'community';
  stars?: number;
}

// How long a collection's listing is kept before it is read again
const LISTING_TTL_MS = 60 * 60_000;
// The most skills read out of one collection
const MAX_PER_SOURCE = 60;
const MAX_RESULTS = 8;
const DESCRIPTION_MAX = 300;

interface Listed {
  name: string;
  description: string;
  url: string;
}

const clean = (text: string, max: number) => {
  const flat = stripInvisible(text).replace(/\s+/g, ' ').trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
};

/** How well a skill's name and description answer the words he asked with, 0…1. */
export function relevance(query: string, item: { name: string; description: string }): number {
  const wanted = [...new Set(meaningWords(query))];
  if (!wanted.length) return 0;
  const name = new Set(meaningWords(item.name.replace(/[-_]/g, ' ')));
  const about = new Set(meaningWords(item.description));
  let score = 0;
  for (const word of wanted) {
    if (name.has(word)) score += 1;
    else if (about.has(word)) score += 0.6;
    // A word that starts one of its words ("spread" in "spreadsheet")
    else if ([...name, ...about].some(other => other.startsWith(word) || word.startsWith(other))) score += 0.4;
  }
  return Math.min(1, score / wanted.length);
}

async function getJson<T>(fetcher: Fetcher, url: string, signal?: AbortSignal): Promise<T> {
  const response = await fetcher(url, {
    headers: { Accept: 'application/vnd.github+json' },
    signal,
  });
  if (response.status === 403 || response.status === 429) {
    throw new AppError(
      'rate_limit',
      'GitHub’s limit for searching without signing in is used up for now. Try again in an hour, or give Ava a link.',
    );
  }
  if (!response.ok) throw new AppError('unavailable', `GitHub answered ${response.status}.`);
  return (await response.json()) as T;
}

export class SkillFinder {
  private readonly listings = new Map<string, { at: number; items: Listed[] }>();

  constructor(
    private readonly deps: {
      fetch: Fetcher;
      now: () => number;
      sources?: readonly TrustedSkillSource[];
    },
  ) {}

  /** Every skill in a trusted collection: its SKILL.md files' names and descriptions, read once an hour. */
  private async listing(source: TrustedSkillSource, signal?: AbortSignal): Promise<Listed[]> {
    const key = `${source.owner}/${source.repo}`;
    const kept = this.listings.get(key);
    if (kept && this.deps.now() - kept.at < LISTING_TTL_MS) return kept.items;
    const tree = await getJson<{ tree?: { path: string; type: string }[] }>(
      this.deps.fetch,
      `https://api.github.com/repos/${encodeURIComponent(source.owner)}/${encodeURIComponent(source.repo)}/git/trees/HEAD?recursive=1`,
      signal,
    );
    const files = (tree.tree ?? [])
      .filter(entry => entry.type === 'blob' && /(^|\/)SKILL\.md$/i.test(entry.path))
      .slice(0, MAX_PER_SOURCE);
    const items: Listed[] = [];
    await Promise.all(
      files.map(async file => {
        const dir = file.path.includes('/') ? file.path.slice(0, file.path.lastIndexOf('/')) : '';
        const raw = `https://raw.githubusercontent.com/${source.owner}/${source.repo}/HEAD/${file.path
          .split('/')
          .map(encodeURIComponent)
          .join('/')}`;
        try {
          const response = await this.deps.fetch(raw, { signal });
          if (!response.ok) return;
          const text = (await response.text()).slice(0, 200_000);
          const parsed = parseSkill(text, dir.slice(dir.lastIndexOf('/') + 1) || source.repo);
          items.push({
            name: clean(parsed.name, 100),
            description: clean(parsed.description, DESCRIPTION_MAX),
            url: `https://github.com/${source.owner}/${source.repo}/tree/HEAD/${dir}`.replace(/\/$/, ''),
          });
        } catch {
          // A file that is not a skill is left out of the list
        }
      }),
    );
    items.sort((a, b) => a.name.localeCompare(b.name));
    this.listings.set(key, { at: this.deps.now(), items });
    return items;
  }

  /** Public repositories that say they hold agent skills, for what he asked. */
  private async community(query: string, signal?: AbortSignal): Promise<FoundSkill[]> {
    const q = `${query} SKILL.md in:name,description,readme`;
    const found = await getJson<{
      items?: { full_name: string; html_url: string; description: string | null; stargazers_count: number }[];
    }>(
      this.deps.fetch,
      `https://api.github.com/search/repositories?q=${encodeURIComponent(q)}&sort=stars&order=desc&per_page=5`,
      signal,
    );
    return (found.items ?? []).map(item => ({
      name: clean(item.full_name, 100),
      description: clean(item.description ?? '', DESCRIPTION_MAX),
      url: item.html_url,
      source: `GitHub, ${clean(item.full_name, 100)}`,
      trust: 'community' as const,
      stars: item.stargazers_count,
    }));
  }

  /**
   * Skills for what he asked: the trusted collections' best matches first, then community repositories. A source that
   * cannot be read is skipped and named in `problems`.
   */
  async find(query: string, signal?: AbortSignal): Promise<{ results: FoundSkill[]; problems: string[] }> {
    const words = query.replace(/\s+/g, ' ').trim().slice(0, 120);
    if (!meaningWords(words).length) throw new AppError('invalid', 'Say in a few words what the skill should do.');
    const problems: string[] = [];
    const curated: Array<FoundSkill & { score: number }> = [];
    for (const source of this.deps.sources ?? TRUSTED_SKILL_SOURCES) {
      try {
        for (const item of await this.listing(source, signal)) {
          const score = relevance(words, item);
          if (score >= 0.3) {
            curated.push({ ...item, source: source.label, trust: 'curated', score });
          }
        }
      } catch (error) {
        problems.push(`${source.label}: ${(error as Error).message}`.slice(0, 200));
      }
    }
    curated.sort((a, b) => b.score - a.score || a.name.localeCompare(b.name));
    let community: FoundSkill[] = [];
    try {
      community = await this.community(words, signal);
    } catch (error) {
      problems.push(`GitHub search: ${(error as Error).message}`.slice(0, 200));
    }
    const results = [...curated.slice(0, 5).map(({ score: _score, ...item }) => item), ...community].slice(
      0,
      MAX_RESULTS,
    );
    return { results, problems };
  }
}

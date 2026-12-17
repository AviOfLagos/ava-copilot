import { skillHash } from './external';
import { MAX_SKILL_CHARS, skillId } from './parse';
import type { ParsedSkill, SkillRecord, SkillReference } from './parse';

/**
 * One skill per job: before Ava adds a skill (installed, pasted or taught), she looks for one he already has that does
 * something similar, and proposes to update that one instead (docs/skills.md). Plain code, no model: the same inputs
 * always give the same match and the same merged text, so the diff he approves in the app is exactly what the browser
 * saves.
 */

// A skill at or above this score is "similar": Ava proposes an update instead of a new skill
export const SIMILAR_AT = 0.42;
// The most of a skill's own versions kept, so an update can be undone
export const MAX_SKILL_VERSIONS = 5;

type Comparable = Pick<ParsedSkill, 'name' | 'description' | 'urls' | 'keywords' | 'body'>;

const STOP = new Set(
  `the and for with that this from into onto your you are was were will can not but all any its how what when where
  which who why use used using uses page pages site sites skill skills task tasks tips tip agent ava then than them
  they their there these those has have had been being each every only also just more most some such very about
  after before over under should would could must may might here http https www com org net`
    .split(/\s+/)
    .filter(Boolean),
);

/** A word reduced to a rough stem, so "invoices", "invoicing" and "invoice" meet. */
function stem(word: string): string {
  return word
    .replace(/(ies)$/, 'y')
    .replace(/(ing|ed|es|s)$/, '')
    .replace(/e$/, '');
}

/** The words of a text that carry meaning, stemmed. */
export function meaningWords(text: string): string[] {
  return text
    .toLowerCase()
    .normalize('NFKD')
    .split(/[^\p{L}\p{N}]+/u)
    .filter(word => word.length >= 3 && !STOP.has(word) && !/^\d+$/.test(word))
    .map(stem)
    .filter(word => word.length >= 3);
}

function counts(words: string[]): Map<string, number> {
  const map = new Map<string, number>();
  for (const word of words) map.set(word, (map.get(word) ?? 0) + 1);
  return map;
}

/** Cosine similarity of two bags of words, 0…1. */
function cosine(a: string[], b: string[]): number {
  if (!a.length || !b.length) return 0;
  const left = counts(a);
  const right = counts(b);
  let dot = 0;
  for (const [word, n] of left) dot += n * (right.get(word) ?? 0);
  const norm = (map: Map<string, number>) => Math.sqrt([...map.values()].reduce((sum, n) => sum + n * n, 0));
  return dot / (norm(left) * norm(right));
}

/** Share of the smaller set found in the other, 0…1. */
function overlap(a: Iterable<string>, b: Iterable<string>): number {
  const left = new Set(a);
  const right = new Set(b);
  if (!left.size || !right.size) return 0;
  let shared = 0;
  for (const item of left) if (right.has(item)) shared += 1;
  return shared / Math.min(left.size, right.size);
}

/** The sites a skill's URL patterns name, e.g. "mail.google.com" for "*.mail.google.com/*". */
export function skillHosts(patterns: string[]): string[] {
  return patterns
    .map(pattern =>
      pattern
        .trim()
        .replace(/^[a-z*]+:\/\//i, '')
        .split('/')[0]
        .replace(/^\*\./, '')
        .replace(/:.*$/, '')
        .replace(/^www\./, '')
        .toLowerCase(),
    )
    .filter(host => host && !host.includes('*'));
}

export type SimilarReason = 'same_name' | 'same_site' | 'similar_purpose' | 'similar_text';

export interface SimilarSkill {
  id: string;
  name: string;
  score: number;
  reasons: SimilarReason[];
}

/** How alike two skills are, 0…1, and why. */
export function skillSimilarity(a: Comparable, b: Comparable): { score: number; reasons: SimilarReason[] } {
  const reasons: SimilarReason[] = [];
  if (skillId(a.name) && skillId(a.name) === skillId(b.name)) return { score: 1, reasons: ['same_name'] };
  const name = overlap(meaningWords(a.name.replace(/-/g, ' ')), meaningWords(b.name.replace(/-/g, ' ')));
  const purpose = cosine(
    meaningWords(`${a.name.replace(/-/g, ' ')} ${a.description} ${a.keywords.join(' ')}`),
    meaningWords(`${b.name.replace(/-/g, ' ')} ${b.description} ${b.keywords.join(' ')}`),
  );
  const text = cosine(meaningWords(a.body), meaningWords(b.body));
  const hostsA = skillHosts(a.urls);
  const hostsB = skillHosts(b.urls);
  const site = overlap(hostsA, hostsB);
  // Two skills for different sites are different skills, however alike their words
  const otherSites = hostsA.length > 0 && hostsB.length > 0 && site === 0;
  const score = otherSites ? 0 : Math.min(1, 0.25 * name + 0.3 * purpose + 0.25 * text + 0.2 * site);
  if (site > 0) reasons.push('same_site');
  if (purpose >= 0.4 || name >= 0.5) reasons.push('similar_purpose');
  if (text >= 0.4) reasons.push('similar_text');
  return { score: Math.round(score * 100) / 100, reasons };
}

/**
 * The skill he already has that is most like `incoming`, if any is alike enough. Only his own skills are updated:
 * a built-in one is never a match. `except` leaves one out (the skill an edit is of).
 */
export function findSimilarSkill(
  incoming: Comparable,
  skills: Array<Comparable & Pick<SkillRecord, 'id' | 'source'> & { awaitingReview?: boolean }>,
  except = '',
): SimilarSkill | null {
  let best: SimilarSkill | null = null;
  for (const skill of skills) {
    // A built-in one is never updated, nor one someone else wrote that he has not read yet
    if (skill.source === 'builtin' || skill.id === except || skill.awaitingReview) continue;
    const { score, reasons } = skillSimilarity(incoming, skill);
    if (score >= SIMILAR_AT && (!best || score > best.score)) best = { id: skill.id, name: skill.name, score, reasons };
  }
  return best;
}

const lineKey = (line: string) => line.trim().toLowerCase().replace(/\s+/g, ' ');

/**
 * The existing skill with what `incoming` adds: its own name and words stay first; sites and keywords it lacks are
 * added; lines of the new text it does not already say are added under a heading. `changed` is false when the new
 * skill says nothing the old one does not.
 *
 * @throws When the merged skill would be longer than a skill may be
 */
export function mergeSkill(
  existing: Comparable & { references?: SkillReference[] },
  incoming: Comparable & { references?: SkillReference[] },
): { skill: ParsedSkill & { references: SkillReference[] }; changed: boolean } {
  const known = new Set(existing.body.split('\n').map(lineKey).filter(Boolean));
  const added: string[] = [];
  let blank = false;
  for (const line of incoming.body.split('\n')) {
    const key = lineKey(line);
    if (!key) {
      blank = added.length > 0;
      continue;
    }
    // Headings and lines the old skill already has are not repeated
    if (known.has(key)) continue;
    if (blank) added.push('');
    blank = false;
    added.push(line.trimEnd());
    known.add(key);
  }
  const urls = [...existing.urls, ...incoming.urls.filter(url => !existing.urls.includes(url))];
  const keywords = [
    ...existing.keywords,
    ...incoming.keywords.filter(word => !existing.keywords.some(own => own.toLowerCase() === word.toLowerCase())),
  ].slice(0, 20);
  // A line that is only a heading or a rule adds nothing on its own
  const substantive = added.some(line => line.trim() && !/^(#+\s|[-*_]{3,}$)/.test(line.trim()));
  const heading = `## Added from ${incoming.name.replace(/\s+/g, ' ').trim()}`;
  const body = substantive ? `${existing.body.trimEnd()}\n\n${heading}\n\n${added.join('\n').trim()}` : existing.body;
  const references = [...(existing.references ?? [])];
  for (const reference of incoming.references ?? []) {
    if (!references.some(own => own.path === reference.path)) references.push(reference);
  }
  const skill = {
    name: existing.name,
    description: existing.description || incoming.description,
    urls,
    keywords,
    body,
    references,
  };
  if (skill.body.length > MAX_SKILL_CHARS) {
    throw new Error(
      `"${existing.name}" with what is new would be too long (${skill.body.length} characters; the most is ${MAX_SKILL_CHARS}). Add it as a new skill instead.`,
    );
  }
  const changed =
    substantive ||
    urls.length !== existing.urls.length ||
    keywords.length !== existing.keywords.length ||
    references.length !== (existing.references?.length ?? 0) ||
    skill.description !== existing.description;
  return { skill, changed };
}

/**
 * The hash of what a merged skill says, its extra files left out: the app sees a skill's text but not its files, so
 * this is what it and the browser both compute for "Update it instead".
 */
export const mergeContentHash = (skill: Pick<ParsedSkill, 'name' | 'description' | 'urls' | 'keywords' | 'body'>) =>
  skillHash({ ...skill, references: [] });

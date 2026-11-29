/**
 * Settings › Memory › About you in the window: the same changes the extension's page makes to the `about-you`
 * record (src/storage/lib/identity/memory.ts), on the plain record Ava Brain mirrors.
 */

export const FACT_CATEGORIES = ['name', 'role', 'company', 'person', 'preference', 'goal', 'other'] as const;
export type FactCategory = (typeof FACT_CATEGORIES)[number];
export const FACT_TEXT_MAX = 280;
export const FACTS_MAX = 150;

export interface Fact {
  id: string;
  text: string;
  category: FactCategory;
  workspaceId: string | null;
  source: 'said' | 'confirmed' | 'settings';
  status: 'active' | 'proposed';
  via: string;
  createdAt: number;
  updatedAt: number;
  previous: { text: string; until: number }[];
}

export interface Goal {
  id: string;
  text: string;
  workspaceId: string | null;
  source: 'user' | 'reflection';
}

const list = <T>(value: unknown): T[] =>
  Array.isArray(value) ? (value.filter(item => item && typeof item === 'object') as T[]) : [];

export const factsOf = (value: Record<string, unknown>): Fact[] =>
  list<Fact>(value.facts).filter(fact => typeof fact.id === 'string' && typeof fact.text === 'string');
export const goalsOf = (value: Record<string, unknown>): Goal[] =>
  list<Goal>(value.goals).filter(goal => typeof goal.id === 'string' && typeof goal.text === 'string');
export const insightsOf = (value: Record<string, unknown>): { id: string; text: string }[] =>
  list<{ id: string; text: string }>(value.insights).filter(item => typeof item.text === 'string');

const oneLine = (text: string) => text.replace(/\s+/g, ' ').trim().slice(0, FACT_TEXT_MAX);
const comparable = (text: string) =>
  text
    .toLowerCase()
    .replace(/[^\p{L}\p{N} ]/gu, '')
    .replace(/\s+/g, ' ')
    .trim();

/** A fact he typed here: active at once, as one added in the extension's Settings. Null when it is empty. */
export function addFact(facts: Fact[], raw: string, category: FactCategory, now: number, id: string): Fact[] | null {
  const text = oneLine(raw);
  if (!text) return null;
  const same = facts.find(fact => comparable(fact.text) === comparable(text) && fact.workspaceId === null);
  if (same) return facts.map(fact => (fact.id === same.id ? { ...fact, status: 'active', updatedAt: now } : fact));
  const fact: Fact = {
    id,
    text,
    category,
    workspaceId: null,
    source: 'settings',
    status: 'active',
    via: 'settings',
    createdAt: now,
    updatedAt: now,
    previous: [],
  };
  let next = [...facts, fact];
  while (next.length > FACTS_MAX) {
    const proposed = next.find(item => item.status === 'proposed' && item.id !== id);
    const drop = proposed ?? [...next].sort((a, b) => a.updatedAt - b.updatedAt)[0];
    next = next.filter(item => item.id !== drop.id);
  }
  return next;
}

/** His OK on a proposed fact: it is used from now on. */
export const confirmFact = (facts: Fact[], id: string, now: number): Fact[] =>
  facts.map(fact => (fact.id === id ? { ...fact, status: 'active', source: 'confirmed', updatedAt: now } : fact));

export const removeFact = (facts: Fact[], id: string): Fact[] => facts.filter(fact => fact.id !== id);

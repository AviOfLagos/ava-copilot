import type { KnowledgeItem, UserFact } from '@extension/storage';
import { keyWords } from '../identity/recall';

/**
 * "Is this still true?" (issue #269): what Ava keeps that may have gone out of date, found by plain code, no model.
 *
 * - A saved page, document or note not saved again or checked for `staleDays` days. Chats, meetings and other
 *   records of what happened are history, never stale.
 * - Two facts about the user that cannot both be true: the same sentence with a different number ("charges 29 a
 *   month" and "charges 39 a month"), or two answers to a question that has one answer ("Banks with A" and "Banks
 *   with B", two names, two companies in the same place).
 *
 * Each becomes a card the user answers in one click. A card answered stays answered until what it is about changes.
 */

export const DEFAULT_STALE_DAYS = 90;
const DAY = 86_400_000;

export type CheckCard =
  | {
      kind: 'stale';
      id: string;
      itemId: string;
      title: string;
      url: string;
      workspaceId: string | null;
      // When it was last saved or confirmed
      since: number;
      days: number;
    }
  | {
      kind: 'conflict';
      id: string;
      // Older first
      facts: [Pick<UserFact, 'id' | 'text' | 'updatedAt'>, Pick<UserFact, 'id' | 'text' | 'updatedAt'>];
      workspaceId: string | null;
      // Why code thinks they disagree
      why: 'number' | 'one-answer';
    };

// Saved things that can go out of date; chats, meetings, imported sessions and what was heard are history
const SAVED: KnowledgeItem['sourceType'][] = ['page', 'note'];
// Copies kept in step with somewhere else (Ava Brain's documents, the Obsidian vault, WhatsApp chats read again):
// the next sync brings them back, so forgetting one here would not stick, and their source keeps them current
const SYNCED = /^(?:brain:|vault:|whatsapp:)/;

/** When a saved item was last saved again or confirmed by the user. */
export const lastChecked = (item: Pick<KnowledgeItem, 'updatedAt' | 'checkedAt'>): number =>
  Math.max(item.updatedAt, item.checkedAt ?? 0);

/** Saved pages and notes not saved again or confirmed for `staleDays` days, oldest first. */
export function staleSources(items: KnowledgeItem[], now: number, staleDays = DEFAULT_STALE_DAYS): CheckCard[] {
  if (staleDays <= 0) return [];
  return items
    .filter(
      item =>
        SAVED.includes(item.sourceType) && !SYNCED.test(item.sourceId) && now - lastChecked(item) >= staleDays * DAY,
    )
    .sort((a, b) => lastChecked(a) - lastChecked(b))
    .map(item => ({
      kind: 'stale',
      // A new card once it is saved again or confirmed and then goes stale again
      id: `stale:${item.id}:${lastChecked(item)}`,
      itemId: item.id,
      title: item.title,
      url: item.url,
      workspaceId: item.workspaceId ?? null,
      since: lastChecked(item),
      days: Math.floor((now - lastChecked(item)) / DAY),
    }));
}

// A fact with one answer at a time: "Banks with …", "Lives in …", "Accountant is …". A verb counts only with the
// word that makes it a place ("Works at", not "Works best before noon")
const ONE_ANSWER_NOUN =
  /^(?:my\s+|the\s+|our\s+)?(accountant|bank|birthday|dentist|doctor|lawyer|broker|landlord|salary|rent|address|email|phone|passport|mortgage|gp)\b/i;
const ONE_ANSWER_VERB = /^(lives|lived|is based|based|works|banks|moved)\s+(at|in|for|with|from|to)\b/i;
// Categories with one answer per place: a second name in the same workspace disagrees with the first
const ONE_PER_PLACE: UserFact['category'][] = ['name'];

/** The question a fact answers when it has one answer at a time ("lives", "accountant"), or null. */
export function oneAnswerLead(text: string): string | null {
  const trimmed = text.trim();
  const noun = ONE_ANSWER_NOUN.exec(trimmed);
  if (noun) return noun[1].toLowerCase();
  const verb = ONE_ANSWER_VERB.exec(trimmed);
  return verb
    ? verb[1]
        .toLowerCase()
        .replace(/^is /, '')
        .replace(/^lived$/, 'lives')
    : null;
}

const NUMBER = /^\d+([.,]\d+)?$/;
const NUMBER_WORDS: Record<string, string> = Object.fromEntries(
  'zero one two three four five six seven eight nine ten eleven twelve'.split(' ').map((word, n) => [word, String(n)]),
);

function words(text: string): { plain: string[]; numbers: string[] } {
  const all = keyWords(text).map(word => NUMBER_WORDS[word] ?? word);
  // Numbers read on their own: keyWords drops one-digit words, and "1,200" is one number, not two
  const digits = (text.match(/\d+(?:[.,]\d+)*/g) ?? []).map(number => number.replace(/,/g, ''));
  const spelled = keyWords(text)
    .map(word => NUMBER_WORDS[word])
    .filter((value): value is string => Boolean(value));
  return { plain: all.filter(word => !NUMBER.test(word)), numbers: [...digits, ...spelled] };
}

function jaccard(a: string[], b: string[]): number {
  const left = new Set(a);
  const right = new Set(b);
  const shared = [...left].filter(word => right.has(word)).length;
  const all = new Set([...left, ...right]).size;
  return all ? shared / all : 0;
}

/** Why two facts cannot both be true, or null when they can. */
export function disagree(a: UserFact, b: UserFact): 'number' | 'one-answer' | null {
  if ((a.workspaceId ?? null) !== (b.workspaceId ?? null)) return null;
  const left = words(a.text);
  const right = words(b.text);
  if (left.plain.join(' ') === right.plain.join(' ') && left.numbers.join(' ') === right.numbers.join(' ')) {
    return null;
  }
  // The same sentence with a different number
  if (
    left.numbers.length &&
    right.numbers.length &&
    left.numbers.join(' ') !== right.numbers.join(' ') &&
    jaccard(left.plain, right.plain) >= 0.6
  ) {
    return 'number';
  }
  // Two answers to a question with one answer
  if (ONE_PER_PLACE.includes(a.category) && a.category === b.category) return 'one-answer';
  const lead = oneAnswerLead(a.text);
  if (lead && lead === oneAnswerLead(b.text)) {
    const restA = left.plain.slice(1);
    const restB = right.plain.slice(1);
    // "Works at A" and "Works at B" disagree; "Works at A on Mondays" and "Works at A" do not
    if (restA.length && restB.length && jaccard(restA, restB) < 0.34) return 'one-answer';
  }
  return null;
}

/** Pairs of active facts that disagree, each pair once, newest disagreement first. */
export function conflictingFacts(facts: UserFact[]): CheckCard[] {
  const active = facts.filter(fact => fact.status === 'active');
  const cards: CheckCard[] = [];
  for (let i = 0; i < active.length; i++) {
    for (let j = i + 1; j < active.length; j++) {
      const why = disagree(active[i], active[j]);
      if (!why) continue;
      const [older, newer] =
        active[i].updatedAt <= active[j].updatedAt ? [active[i], active[j]] : [active[j], active[i]];
      cards.push({
        kind: 'conflict',
        // Changes when either fact is edited, so an answered pair asks again only if one of them changed
        id: `conflict:${older.id}@${older.updatedAt}|${newer.id}@${newer.updatedAt}`,
        facts: [
          { id: older.id, text: older.text, updatedAt: older.updatedAt },
          { id: newer.id, text: newer.text, updatedAt: newer.updatedAt },
        ],
        workspaceId: older.workspaceId ?? null,
        why,
      });
    }
  }
  const newest = (card: CheckCard) => (card.kind === 'conflict' ? card.facts[1].updatedAt : 0);
  return cards.sort((a, b) => newest(b) - newest(a));
}

export interface CheckAnswers {
  // Card id → until when it is put aside (a far future for one that was answered)
  [cardId: string]: number;
}

/** The cards still waiting: conflicts first (they make answers wrong), then the oldest stale sources. */
export function openCards(
  input: { items: KnowledgeItem[]; facts: UserFact[]; answers: CheckAnswers; now: number; staleDays?: number },
  limit = 12,
): CheckCard[] {
  const waiting = (card: CheckCard) => !(input.answers[card.id] > input.now);
  return [
    ...conflictingFacts(input.facts).filter(waiting),
    ...staleSources(input.items, input.now, input.staleDays).filter(waiting),
  ].slice(0, limit);
}

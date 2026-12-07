/**
 * Memory evals: how much of what Ava keeps one `recall` call finds, on a made-up owner's memory
 * (evals/memory/fixture.ts). A question counts as found when the record that answers it is in the top three
 * results. Each line prints the score and fails if it falls below the floor, so recall can only get better.
 */
import { describe, expect, it } from 'vitest';
import { searchFacts } from '@src/background/identity/recall';
import type { UserFact } from '@extension/storage';
import { conflictingFacts, disagree } from '@src/background/freshness/check';
import { FACT_PAIRS, FACTS, QUESTIONS } from './memory/fixture';
import type { RecallQuestion, Store } from './memory/fixture';

type Found = { store: Store; id: string };

/** What one `recall` call reaches, as the action runs it. */
async function recall(question: RecallQuestion): Promise<Found[]> {
  return searchFacts(FACTS, question.question, question.workspaceId, 3).map(found => ({
    store: 'fact' as const,
    id: found.fact.id,
  }));
}

// The lowest score each line may have; raise a floor when a change makes recall better
const FLOORS: Record<Store | 'all', number> = { fact: 8, person: 0, note: 0, task: 0, all: 8 };
const CONFLICT_FLOOR = 10;

describe('memory evals', async () => {
  const results = await Promise.all(
    QUESTIONS.map(async question => {
      const top = (await recall(question)).slice(0, 3);
      return { question, found: top.some(hit => hit.store === question.expect.store && hit.id === question.expect.id) };
    }),
  );
  const score = (store: Store | 'all') => {
    const asked = results.filter(result => store === 'all' || result.question.expect.store === store);
    return { found: asked.filter(result => result.found).length, asked: asked.length };
  };

  for (const store of ['fact', 'person', 'note', 'task', 'all'] as const) {
    const { found, asked } = score(store);
    it(`recall finds ${store === 'all' ? 'any record' : `a ${store}`}: ${found}/${asked} (floor ${FLOORS[store]})`, () => {
      expect(found).toBeGreaterThanOrEqual(FLOORS[store]);
    });
  }

  // "Is this still true?" (#269): pairs that cannot both be true are caught, and the rest are left alone
  const asFact = (id: string, text: string): UserFact => ({ ...FACTS[0], id, text, category: 'other' });
  const flagged = FACT_PAIRS.map(pair => ({
    pair,
    flagged: disagree(asFact('a', pair.a), asFact('b', pair.b)) !== null,
  }));
  const caught = flagged.filter(one => one.pair.disagree && one.flagged).length;
  const wanted = FACT_PAIRS.filter(pair => pair.disagree).length;
  const falseAlarms = flagged.filter(one => !one.pair.disagree && one.flagged).length;
  it(`facts that disagree are caught: ${caught}/${wanted} (floor ${CONFLICT_FLOOR})`, () => {
    expect(caught).toBeGreaterThanOrEqual(CONFLICT_FLOOR);
  });
  it(`facts that can both be true are left alone: ${FACT_PAIRS.length - wanted - falseAlarms}/${FACT_PAIRS.length - wanted}`, () => {
    expect(falseAlarms).toBe(0);
  });
  const wholeMemory = conflictingFacts(FACTS).length;
  it(`a whole memory of ${FACTS.length} true facts raises ${wholeMemory} false alarms`, () => {
    expect(wholeMemory).toBe(0);
  });
});

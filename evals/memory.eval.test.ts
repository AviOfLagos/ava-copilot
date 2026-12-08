/**
 * Memory evals: how much of what Ava keeps one `recall` call finds, on a made-up owner's memory
 * (evals/memory/fixture.ts). A question counts as found when the record that answers it is in the top three
 * results. Each line prints the score and fails if it falls below the floor, so recall can only get better.
 */
import { describe, expect, it } from 'vitest';
import { KbIndex } from '@src/background/kb/search';
import { recallFrom } from '@src/background/memory/recall';
import { routeMemory } from '@src/background/memory/route';
import { namesInOwnMessages } from '@src/background/people/mentions';
import type { UserFact } from '@extension/storage';
import { conflictingFacts, disagree } from '@src/background/freshness/check';
import {
  FACT_PAIRS,
  FACTS,
  NOTES,
  NOW,
  OWN_MESSAGES,
  OWN_MESSAGES_HELD_OUT,
  PEOPLE,
  QUESTIONS,
  QUESTIONS_HELD_OUT,
  ROUTED,
  ROUTED_HELD_OUT,
  TASKS,
} from './memory/fixture';
import type { RecallQuestion, Store } from './memory/fixture';

type Found = { store: Store; id: string };

const index = new KbIndex(
  NOTES.map(note => note.item),
  NOTES.map(note => note.chunk),
);

/** What one `recall` call reaches, as the action runs it: every store, the knowledge base by keyword only. */
async function recall(question: RecallQuestion): Promise<Found[]> {
  const notes = index.search(question.question, null, { limit: 6, now: NOW, workspaceId: question.workspaceId });
  return recallFrom({ facts: FACTS, people: PEOPLE, tasks: TASKS, notes }, question.question, question.workspaceId).map(
    found => ({ store: found.kind, id: found.id }),
  );
}

// The lowest score each line may have; raise a floor when a change makes recall better
const FLOORS: Record<Store | 'all', number> = { fact: 8, person: 6, note: 6, task: 4, all: 24 };
const CONFLICT_FLOOR = 10;
// The issue's bar: at least 90% of 30
const ROUTE_FLOOR = 30;
const HELD_ROUTE_FLOOR = 11;
const HELD_RECALL_FLOOR = 7;
const NAMES_FLOOR = 17;
const WRONG_NAMES_MAX = 0;
const HELD_NAMES_FLOOR = 9;
// "Ask Lagos office": a place after a cue word; left as the held-out set found it
const HELD_WRONG_NAMES_MAX = 1;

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

  // One "remember" front door (#142): each sentence lands in the store it belongs in
  const routed = ROUTED.filter(one => routeMemory(one.sentence) === one.store).length;
  it(`remember files a sentence in the right store: ${routed}/${ROUTED.length} (floor ${ROUTE_FLOOR})`, () => {
    expect(routed).toBeGreaterThanOrEqual(ROUTE_FLOOR);
  });

  // Held out: never used to tune the rules, so these are the honest scores
  const heldRouted = ROUTED_HELD_OUT.filter(one => routeMemory(one.sentence) === one.store).length;
  it(`held out: remember files ${heldRouted}/${ROUTED_HELD_OUT.length} in the right store (floor ${HELD_ROUTE_FLOOR})`, () => {
    expect(heldRouted).toBeGreaterThanOrEqual(HELD_ROUTE_FLOOR);
  });
  const heldFound = (
    await Promise.all(
      QUESTIONS_HELD_OUT.map(async question =>
        (await recall(question))
          .slice(0, 3)
          .some(hit => hit.store === question.expect.store && hit.id === question.expect.id),
      ),
    )
  ).filter(Boolean).length;
  it(`held out: recall finds ${heldFound}/${QUESTIONS_HELD_OUT.length} (floor ${HELD_RECALL_FLOOR})`, () => {
    expect(heldFound).toBeGreaterThanOrEqual(HELD_RECALL_FLOOR);
  });

  // Names in the owner's own WhatsApp messages (#182): people named are found, and nothing else is taken for one
  const scoreNames = (messages: { text: string; names: string[] }[]) => {
    const named = messages.map(message => ({
      want: message.names,
      got: namesInOwnMessages([message.text]).map(mention => mention.name),
    }));
    return {
      wanted: named.reduce((sum, one) => sum + one.want.length, 0),
      found: named.reduce((sum, one) => sum + one.want.filter(name => one.got.includes(name)).length, 0),
      wrong: named.reduce((sum, one) => sum + one.got.filter(name => !one.want.includes(name)).length, 0),
    };
  };
  const names = scoreNames(OWN_MESSAGES);
  const heldNames = scoreNames(OWN_MESSAGES_HELD_OUT);
  it(`names in the owner's WhatsApp messages are found: ${names.found}/${names.wanted} (floor ${NAMES_FLOOR})`, () => {
    expect(names.found).toBeGreaterThanOrEqual(NAMES_FLOOR);
  });
  it(`words taken for a name that is not one: ${names.wrong} (at most ${WRONG_NAMES_MAX})`, () => {
    expect(names.wrong).toBeLessThanOrEqual(WRONG_NAMES_MAX);
  });
  it(`held out: names found ${heldNames.found}/${heldNames.wanted} (floor ${HELD_NAMES_FLOOR})`, () => {
    expect(heldNames.found).toBeGreaterThanOrEqual(HELD_NAMES_FLOOR);
  });
  it(`held out: words taken for a name ${heldNames.wrong} (at most ${HELD_WRONG_NAMES_MAX})`, () => {
    expect(heldNames.wrong).toBeLessThanOrEqual(HELD_WRONG_NAMES_MAX);
  });
});

import { describe, expect, it } from 'vitest';
import type { KnowledgeItem, UserFact } from '@extension/storage';
import { conflictingFacts, disagree, openCards, staleSources } from '../check';

const DAY = 86_400_000;
const NOW = Date.UTC(2026, 11, 1);

function fact(id: string, text: string, extra: Partial<UserFact> = {}): UserFact {
  return {
    id,
    text,
    category: 'other',
    workspaceId: null,
    source: 'said',
    status: 'active',
    via: 'chat',
    createdAt: NOW,
    updatedAt: NOW - Number(id.replace(/\D/g, '') || 0) * DAY,
    previous: [],
    ...extra,
  };
}

function item(
  id: string,
  sourceType: KnowledgeItem['sourceType'],
  ageDays: number,
  checkedAgo?: number,
): KnowledgeItem {
  return {
    id,
    sourceType,
    sourceId: id,
    title: id,
    url: '',
    sourceDate: NOW - ageDays * DAY,
    sourceUpdatedAt: NOW - ageDays * DAY,
    createdAt: NOW - ageDays * DAY,
    updatedAt: NOW - ageDays * DAY,
    chunkCount: 1,
    unembedded: 0,
    ...(checkedAgo === undefined ? {} : { checkedAt: NOW - checkedAgo * DAY }),
  };
}

describe('staleSources', () => {
  it('asks about saved pages and notes not saved or checked for the set days, never chats or meetings', () => {
    const cards = staleSources(
      [
        item('page:old', 'page', 120),
        item('note:old', 'note', 300),
        item('page:new', 'page', 10),
        item('page:checked', 'page', 400, 5),
        item('thread:old', 'thread', 400),
        item('meeting:old', 'meeting', 400),
      ],
      NOW,
      90,
    );
    expect(cards.map(card => card.kind === 'stale' && card.itemId)).toEqual(['note:old', 'page:old']);
    expect(cards[0]).toMatchObject({ days: 300 });
  });

  it('asks about nothing when the setting is 0', () => {
    expect(staleSources([item('page:old', 'page', 999)], NOW, 0)).toEqual([]);
  });
});

describe('disagree', () => {
  it('finds the same sentence with another number', () => {
    expect(
      disagree(
        fact('f1', 'Lantern Loaf charges bakeries 29 a month'),
        fact('f2', 'Lantern Loaf charges bakeries 39 a month'),
      ),
    ).toBe('number');
  });

  it('finds two answers to a question with one answer', () => {
    expect(disagree(fact('f1', 'Banks with Harbor Mutual'), fact('f2', 'Banks with Crestline'))).toBe('one-answer');
    expect(disagree(fact('f1', 'Lives in Northgate'), fact('f2', 'Lives in Hillcrest'))).toBe('one-answer');
    expect(
      disagree(
        fact('f1', 'Is called Remi', { category: 'name' }),
        fact('f2', 'Is called Remy Q', { category: 'name' }),
      ),
    ).toBe('one-answer');
  });

  it('leaves facts that can both be true', () => {
    expect(disagree(fact('f1', 'Prefers short answers'), fact('f2', 'Prefers WhatsApp to email'))).toBeNull();
    expect(disagree(fact('f1', 'Works at Kiln on Mondays'), fact('f2', 'Works at Kiln'))).toBeNull();
    expect(disagree(fact('f1', 'Son is learning the violin'), fact('f2', 'Son plays football'))).toBeNull();
    // Another workspace is another place
    expect(
      disagree(fact('f1', 'Banks with Harbor Mutual'), fact('f2', 'Banks with Crestline', { workspaceId: 'ws' })),
    ).toBeNull();
  });
});

describe('openCards', () => {
  const facts = [fact('f1', 'Banks with Harbor Mutual'), fact('f2', 'Banks with Crestline')];
  const items = [item('page:old', 'page', 120)];

  it('puts disagreements first, older fact first, and leaves what was answered', () => {
    const cards = openCards({ facts, items, answers: {}, now: NOW, staleDays: 90 });
    expect(cards.map(card => card.kind)).toEqual(['conflict', 'stale']);
    const conflict = cards[0];
    expect(conflict.kind === 'conflict' && conflict.facts.map(one => one.id)).toEqual(['f2', 'f1']);
    const answered = openCards({ facts, items, answers: { [conflict.id]: NOW + DAY }, now: NOW, staleDays: 90 });
    expect(answered.map(card => card.kind)).toEqual(['stale']);
    // Put aside until a time that has passed: asked again
    expect(openCards({ facts, items, answers: { [conflict.id]: NOW - 1 }, now: NOW })).toHaveLength(2);
  });

  it('asks again about a pair once one of the facts changed', () => {
    const [card] = conflictingFacts(facts);
    const edited = [facts[0], { ...facts[1], updatedAt: NOW }];
    expect(conflictingFacts(edited)[0].id).not.toBe(card.id);
  });

  it('skips facts waiting for confirmation', () => {
    expect(conflictingFacts([facts[0], { ...facts[1], status: 'proposed' }])).toEqual([]);
  });
});

describe('review fixes', () => {
  it('finds one-digit numbers and numbers with thousands', () => {
    expect(disagree(fact('f1', 'Has 2 kids'), fact('f2', 'Has 3 kids'))).toBe('number');
    expect(disagree(fact('f1', 'Rent is 1,200 a month'), fact('f2', 'Rent is 2,200 a month'))).toBe('number');
    expect(disagree(fact('f1', 'Rent is 1,200 a month'), fact('f2', 'Rent is 1200 a month'))).toBeNull();
  });

  it('never asks about copies kept in step with somewhere else', () => {
    const synced = ['brain:doc', 'vault:notes/a.md', 'whatsapp:team'].map(sourceId => ({
      ...item(`page:${sourceId}`, 'page', 400),
      sourceId,
    }));
    expect(staleSources(synced, NOW, 90)).toEqual([]);
  });
});

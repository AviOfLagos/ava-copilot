import { describe, expect, it } from 'vitest';
import {
  DESKTOP_KNOWLEDGE_ROUTES,
  desktopKnowledgeItemReplySchema,
  desktopKnowledgeListReplySchema,
  desktopMemoryReplySchema,
} from '@protocol';
import type { BrainDataItem } from '@protocol';
import { AvaStore } from '../assistant/store';
import { DataStore } from '../data/store';
import { SNIPPET_CHARS, countsByFrom, knowledgeRoutes } from '../knowledge/routes';
import type { RouteContext } from '../http/server';

// Made-up records only: the repo is public
const item = (id: string, title: string, from: string, text = '', updatedAt = 1000): BrainDataItem => ({
  id,
  title,
  text,
  facts: { from, date: '2026-11-20' },
  aliases: [],
  updatedAt,
});

function setup() {
  const ava = new AvaStore(':memory:');
  const data = new DataStore(ava.database);
  data.importPart(
    {
      kind: 'knowledge',
      importId: 'import-1',
      first: true,
      last: true,
      items: [
        item('k1', 'Pricing notes', 'note', 'Plans at three tiers. '.repeat(30), 3000),
        item('k2', 'Design review', 'meeting', 'We chose the darker header.', 2000),
        item('k3', 'Launch checklist', 'page', 'Ship on Tuesday.', 1000),
      ],
    },
    1,
  );
  const routes = knowledgeRoutes({ data, memory: ava, now: () => 5 });
  const call = async (path: string, body: unknown = {}) => {
    const route = routes.find(entry => entry.path === path)!;
    expect(route.auth).toBe('desktop');
    return ((await route.handler({ body } as RouteContext)) as { body: unknown }).body;
  };
  return { ava, call };
}

describe('knowledge in the window', () => {
  it('lists, searches and narrows by kind, with the counts of every kind', async () => {
    const { call } = setup();
    const all = desktopKnowledgeListReplySchema.parse(await call(DESKTOP_KNOWLEDGE_ROUTES.list));
    expect(all.items.map(entry => entry.id)).toEqual(['k1', 'k2', 'k3']);
    expect(all).toMatchObject({ total: 3, matched: 3, counts: { note: 1, meeting: 1, page: 1 }, importedAt: 1 });
    expect(all.items[0].snippet.length).toBe(SNIPPET_CHARS + 1);
    const found = desktopKnowledgeListReplySchema.parse(await call(DESKTOP_KNOWLEDGE_ROUTES.list, { query: 'header' }));
    expect(found.items.map(entry => entry.id)).toEqual(['k2']);
    const notes = desktopKnowledgeListReplySchema.parse(await call(DESKTOP_KNOWLEDGE_ROUTES.list, { from: 'note' }));
    expect(notes.items.map(entry => entry.id)).toEqual(['k1']);
    expect(notes.total).toBe(3);
  });

  it('opens one item with its whole text, and says when it is gone', async () => {
    const { call } = setup();
    const { item: open } = desktopKnowledgeItemReplySchema.parse(
      await call(DESKTOP_KNOWLEDGE_ROUTES.item, { id: 'k3' }),
    );
    expect(open).toMatchObject({ title: 'Launch checklist', text: 'Ship on Tuesday.', from: 'page' });
    await expect(call(DESKTOP_KNOWLEDGE_ROUTES.item, { id: 'nope' })).rejects.toThrow('no longer');
  });

  it('shows what Ava remembers, and forgets a note on his click', async () => {
    const { ava, call } = setup();
    const kept = ava.remember('He prefers mornings for calls', 10);
    ava.remember('Read on a page: the venue closes at six', 11, true);
    const notes = desktopMemoryReplySchema.parse(await call(DESKTOP_KNOWLEDGE_ROUTES.memory));
    expect(notes.notes.map(note => note.tainted)).toEqual([true, false]);
    const mornings = desktopMemoryReplySchema.parse(await call(DESKTOP_KNOWLEDGE_ROUTES.memory, { query: 'mornings' }));
    expect(mornings.notes).toHaveLength(1);
    await call(DESKTOP_KNOWLEDGE_ROUTES.forget, { id: kept.id });
    expect(ava.recall('mornings')).toEqual([]);
    await expect(call(DESKTOP_KNOWLEDGE_ROUTES.forget, { id: kept.id })).rejects.toThrow('already forgotten');
    await expect(call(DESKTOP_KNOWLEDGE_ROUTES.forget, { id: 'x' })).rejects.toThrow();
  });

  it('counts an item with no kind as other', () => {
    expect(
      countsByFrom([
        { kind: 'knowledge', source: 'import', ...item('a', 'A', 'note') },
        { kind: 'knowledge', source: 'import', ...item('b', 'B', 'note'), facts: {} },
      ]),
    ).toEqual({ note: 1, other: 1 });
  });
});

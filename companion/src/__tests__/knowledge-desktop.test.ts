import { describe, expect, it } from 'vitest';
import {
  DESKTOP_KNOWLEDGE_ROUTES,
  desktopKnowledgeItemReplySchema,
  desktopKnowledgeListReplySchema,
  desktopMemoryReplySchema,
} from '@protocol';
import type { BrainDataItem } from '@protocol';
import { SettingsStore } from '../settings/store';
import { MemoryBook } from '../memory/book';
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
  const settings = new SettingsStore(ava.database);
  const memory = new MemoryBook({ settings, notes: ava, now: () => 50, newId: () => String(++ids) });
  let ids = 0;
  const routes = knowledgeRoutes({
    data,
    memory,
    workspaces: () => [{ id: 'ws-1', name: 'Suture' }],
    now: () => 5,
  });
  const call = async (path: string, body: unknown = {}) => {
    const route = routes.find(entry => entry.path === path)!;
    expect(route.auth).toBe('desktop');
    return ((await route.handler({ body } as RouteContext)) as { body: unknown }).body;
  };
  return { ava, settings, call };
}

const proposed = {
  id: 'fact-p',
  text: 'Prefers calls in the morning',
  category: 'preference',
  workspaceId: null,
  source: 'said',
  status: 'proposed',
  via: 'chat',
  createdAt: 10,
  updatedAt: 10,
  previous: [],
};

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

  it('shows notes kept before the extension sent its memory, and forgets one on his click', async () => {
    const { ava, call } = setup();
    const kept = ava.remember('He prefers mornings for calls', 10);
    ava.remember('Read on a page: the venue closes at six', 11, true);
    const notes = desktopMemoryReplySchema.parse(await call(DESKTOP_KNOWLEDGE_ROUTES.memory));
    expect(notes.shared).toBe(false);
    expect(notes.notes.map(note => note.status)).toEqual(['proposed', 'active']);
    expect(notes.workspaces).toEqual([{ id: 'ws-1', name: 'Suture' }]);
    const mornings = desktopMemoryReplySchema.parse(await call(DESKTOP_KNOWLEDGE_ROUTES.memory, { query: 'mornings' }));
    expect(mornings.notes).toHaveLength(1);
    await call(DESKTOP_KNOWLEDGE_ROUTES.forget, { id: `note-${kept.id}` });
    expect(ava.recall('mornings')).toEqual([]);
    await expect(call(DESKTOP_KNOWLEDGE_ROUTES.forget, { id: `note-${kept.id}` })).rejects.toThrow('already forgotten');
    await expect(call(DESKTOP_KNOWLEDGE_ROUTES.forget, { id: 'x' })).rejects.toThrow();
  });

  it('adds, changes, keeps and forgets his facts in the shared memory', async () => {
    const { settings, call } = setup();
    settings.offer({ name: 'about-you', value: { facts: [proposed], goals: [], insights: [] }, updatedAt: 20 }, 20);
    await call(DESKTOP_KNOWLEDGE_ROUTES.save, {
      text: 'Works with Sam on Suture',
      category: 'person',
      workspaceId: 'ws-1',
    });
    let reply = desktopMemoryReplySchema.parse(await call(DESKTOP_KNOWLEDGE_ROUTES.memory));
    expect(reply.shared).toBe(true);
    const sam = reply.notes.find(note => note.text.startsWith('Works with Sam'))!;
    expect(sam).toMatchObject({ category: 'person', workspaceId: 'ws-1', status: 'active' });

    await call(DESKTOP_KNOWLEDGE_ROUTES.save, { id: 'fact-p', keep: true });
    await call(DESKTOP_KNOWLEDGE_ROUTES.save, {
      id: sam.id,
      text: 'Works with Sam and Ada on Suture',
      workspaceId: null,
    });
    reply = desktopMemoryReplySchema.parse(await call(DESKTOP_KNOWLEDGE_ROUTES.memory));
    expect(reply.notes.find(note => note.id === 'fact-p')?.status).toBe('active');
    expect(reply.notes.find(note => note.id === sam.id)).toMatchObject({
      text: 'Works with Sam and Ada on Suture',
      workspaceId: null,
    });
    // The extension gets every change: the record is newer than the one it sent
    const record = settings.get('about-you')!;
    expect(record.updatedAt).toBeGreaterThan(20);
    const facts = record.value.facts as { id: string; source: string; previous: unknown[] }[];
    expect(facts.find(fact => fact.id === 'fact-p')?.source).toBe('confirmed');
    expect(facts.find(fact => fact.id === sam.id)?.previous).toHaveLength(1);

    await call(DESKTOP_KNOWLEDGE_ROUTES.forget, { id: sam.id });
    reply = desktopMemoryReplySchema.parse(await call(DESKTOP_KNOWLEDGE_ROUTES.memory));
    expect(reply.notes.map(note => note.id)).toEqual(['fact-p']);
    await expect(call(DESKTOP_KNOWLEDGE_ROUTES.save, { id: sam.id, text: 'gone' })).rejects.toThrow('no longer');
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

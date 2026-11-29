import {
  DESKTOP_KNOWLEDGE_ROUTES,
  desktopKnowledgeForgetRequestSchema,
  desktopKnowledgeItemRequestSchema,
  desktopKnowledgeListRequestSchema,
} from '@protocol';
import type { DesktopKnowledgeEntry, DesktopMemoryNote } from '@protocol';
import { fail } from '../errors';
import { json } from '../http/server';
import type { Route } from '../http/server';
import type { DataItem, DataStore } from '../data/store';
import type { MemoryNote } from '../assistant/store';

/**
 * Knowledge and memory in the Ava window (docs/desktop-port.md §3, "knowledge"): his knowledge base as Ava Brain's copy
 * of it has it (read through DataStore; its sync is the "work" stage's), and the notes Ava keeps with `remember`.
 * Auth 'desktop'. Forgetting a note is his own click in his own window, as removing an item is in the extension.
 */

// Items in one list, and the characters of a snippet
export const KNOWLEDGE_SHOWN = 200;
export const SNIPPET_CHARS = 240;
export const MEMORY_SHOWN = 500;

export interface MemorySource {
  recall: (query: string, limit?: number) => MemoryNote[];
  forget: (id: number) => boolean;
}

/** One line of the list: what it is, where it came from, and the start of its text. */
export function knowledgeEntry(item: DataItem): DesktopKnowledgeEntry {
  const text = item.text.replace(/\s+/g, ' ').trim();
  return {
    id: item.id,
    title: item.title,
    from: item.facts.from ?? null,
    url: item.facts.url ?? null,
    date: item.facts.date ?? null,
    snippet: text.length > SNIPPET_CHARS ? `${text.slice(0, SNIPPET_CHARS)}…` : text,
    updatedAt: item.updatedAt,
  };
}

/** How many of each kind ("note", "meeting"…) there are, for the filter's counts. */
export function countsByFrom(items: readonly DataItem[]): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const item of items) {
    const from = item.facts.from ?? 'other';
    counts[from] = (counts[from] ?? 0) + 1;
  }
  return counts;
}

export const memoryNote = (note: MemoryNote): DesktopMemoryNote => ({
  id: note.id,
  text: note.text,
  at: note.at,
  tainted: note.tainted,
});

function parse<T>(
  schema: { safeParse: (body: unknown) => { success: true; data: T } | { success: false } },
  body: unknown,
): T {
  const parsed = schema.safeParse(body ?? {});
  if (!parsed.success) fail('invalid', 'The request is not valid.');
  return parsed.data;
}

export function knowledgeRoutes(deps: { data: DataStore; memory: MemorySource; now: () => number }): Route[] {
  const { data, memory, now } = deps;
  const route = (path: string, name: string, handler: Route['handler']): Route => ({
    method: 'POST',
    path,
    name,
    auth: 'desktop',
    rate: 'desktop',
    handler,
  });
  return [
    route(DESKTOP_KNOWLEDGE_ROUTES.list, 'desktop.knowledge', async ({ body }) => {
      const { query, from } = parse(desktopKnowledgeListRequestSchema, body);
      const all = data.list('knowledge');
      const ofKind = (item: DataItem) => !from || (item.facts.from ?? 'other') === from;
      const found = query.trim() ? data.search('knowledge', query, KNOWLEDGE_SHOWN, ofKind) : all.filter(ofKind);
      return json({
        ok: true,
        importedAt: data.importedAt('knowledge'),
        live: data.live(now()),
        total: all.length,
        counts: countsByFrom(all),
        matched: found.length,
        items: found.slice(0, KNOWLEDGE_SHOWN).map(knowledgeEntry),
      });
    }),
    route(DESKTOP_KNOWLEDGE_ROUTES.item, 'desktop.knowledgeItem', async ({ body }) => {
      const { id } = parse(desktopKnowledgeItemRequestSchema, body);
      const item = data.get('knowledge', id);
      if (!item) fail('not_found', 'That item is no longer in the knowledge base.');
      return json({ ok: true, item: { ...knowledgeEntry(item), text: item.text } });
    }),
    route(DESKTOP_KNOWLEDGE_ROUTES.memory, 'desktop.memory', async ({ body }) => {
      const { query } = parse(desktopKnowledgeListRequestSchema, body);
      return json({ ok: true, notes: memory.recall(query, MEMORY_SHOWN).map(memoryNote) });
    }),
    route(DESKTOP_KNOWLEDGE_ROUTES.forget, 'desktop.forget', async ({ body }) => {
      const { id } = parse(desktopKnowledgeForgetRequestSchema, body);
      if (!memory.forget(id)) fail('not_found', 'Ava had already forgotten that.');
      return json({ ok: true });
    }),
  ];
}

import {
  DESKTOP_KNOWLEDGE_ROUTES,
  desktopKnowledgeForgetRequestSchema,
  desktopKnowledgeItemRequestSchema,
  desktopKnowledgeListRequestSchema,
  desktopMemorySaveRequestSchema,
  knowledgeAddSourceRequestSchema,
  knowledgeSourceRequestSchema,
  desktopMemoryLearnRequestSchema,
} from '@protocol';
import type { DesktopKnowledgeEntry, DesktopMemoryNote } from '@protocol';
import { fail } from '../errors';
import { json } from '../http/server';
import type { Route } from '../http/server';
import { inWorkspace } from '../data/store';
import type { DataItem, DataStore } from '../data/store';
import type { ChatLearner } from '../memory/learn';
import type { MemoryBook, Remembered } from '../memory/book';
import type { KnowledgeSources } from './sources';

/**
 * Knowledge and memory in the Ava window (docs/desktop-port.md §3, "knowledge"): his knowledge base as Ava Brain's copy
 * of it has it (read through DataStore; its sync is the "work" stage's), and what Ava remembers about him (MemoryBook:
 * the memory shared with the extension). Auth 'desktop'. What he adds, changes, keeps or forgets here is his own click
 * in his own window, as in the extension's Settings › Memory.
 */

// Items in one list, and the characters of a snippet
export const KNOWLEDGE_SHOWN = 200;
export const SNIPPET_CHARS = 240;
export const MEMORY_SHOWN = 500;

export type MemorySource = Pick<MemoryBook, 'shared' | 'recall' | 'all' | 'forget' | 'change' | 'remember'>;

/** One line of the list: what it is, where it came from, and the start of its text. */
export function knowledgeEntry(item: DataItem): DesktopKnowledgeEntry {
  const text = item.text.replace(/\s+/g, ' ').trim();
  return {
    id: item.id,
    title: item.title,
    from: item.facts.from ?? null,
    url: item.facts.url ?? null,
    path: item.facts.path ?? null,
    date: item.facts.date ?? null,
    snippet: text.length > SNIPPET_CHARS ? `${text.slice(0, SNIPPET_CHARS)}…` : text,
    updatedAt: item.updatedAt,
    workspaceIds: item.workspaceIds,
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

export const memoryNote = (note: Remembered): DesktopMemoryNote => ({ ...note });

function parse<T>(
  schema: { safeParse: (body: unknown) => { success: true; data: T } | { success: false } },
  body: unknown,
): T {
  const parsed = schema.safeParse(body ?? {});
  if (!parsed.success) fail('invalid', 'The request is not valid.');
  return parsed.data;
}

export function knowledgeRoutes(deps: {
  data: DataStore;
  memory: MemorySource;
  workspaces?: () => { id: string; name: string }[];
  // What he added in the app; tests may leave it out
  sources?: KnowledgeSources;
  // Ava learning from quiet app chats, his switch; tests may leave it out
  learner?: Pick<ChatLearner, 'enabled' | 'setEnabled'>;
  now: () => number;
}): Route[] {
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
      const { query, from, workspace } = parse(desktopKnowledgeListRequestSchema, body);
      // In one workspace (#429), the counts and the total are that workspace's
      const all = data.list('knowledge').filter(item => inWorkspace(item, workspace));
      const ofKind = (item: DataItem) =>
        (!from || (item.facts.from ?? 'other') === from) && inWorkspace(item, workspace);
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
      // What waits for his OK comes first, so a long memory never pushes it past the cut (#422 review)
      const notes = query.trim()
        ? memory.recall(query, MEMORY_SHOWN)
        : [...memory.all()]
            .sort((a, b) => Number(b.status === 'proposed') - Number(a.status === 'proposed'))
            .slice(0, MEMORY_SHOWN);
      return json({
        ok: true,
        shared: memory.shared(),
        notes: notes.map(memoryNote),
        workspaces: deps.workspaces?.() ?? [],
        learn: deps.learner?.enabled() ?? false,
      });
    }),
    route(DESKTOP_KNOWLEDGE_ROUTES.learn, 'desktop.memory.learn', async ({ body }) => {
      const { on } = parse(desktopMemoryLearnRequestSchema, body);
      if (!deps.learner) fail('not_found', 'This Ava Brain does not learn from chats.');
      deps.learner.setEnabled(on);
      return json({ ok: true, learn: deps.learner.enabled() });
    }),
    route(DESKTOP_KNOWLEDGE_ROUTES.forget, 'desktop.forget', async ({ body }) => {
      const { id } = parse(desktopKnowledgeForgetRequestSchema, body);
      if (!memory.forget(id)) fail('not_found', 'Ava had already forgotten that.');
      return json({ ok: true });
    }),
    // His own words in the Memory page: used at once, shared with the browser's Ava
    route(DESKTOP_KNOWLEDGE_ROUTES.save, 'desktop.memorySave', async ({ body }) => {
      const { id, text, category, workspaceId, keep } = parse(desktopMemorySaveRequestSchema, body);
      if (!id) {
        if (!text) fail('invalid', 'Write what Ava should remember.');
        memory.remember(text, { tainted: false, typed: true, category, workspaceId, via: 'app' });
        return json({ ok: true });
      }
      const changed = memory.change(id, { text, category, workspaceId, status: keep ? 'active' : undefined });
      if (!changed) fail('not_found', 'That is no longer in Ava’s memory.');
      return json({ ok: true });
    }),
    route(DESKTOP_KNOWLEDGE_ROUTES.sources, 'desktop.knowledgeSources', async () =>
      json({ ok: true, sources: deps.sources?.list() ?? [] }),
    ),
    route(DESKTOP_KNOWLEDGE_ROUTES.addSource, 'desktop.knowledgeAdd', async ({ body }) => {
      const { kind, target, allowProtected } = parse(knowledgeAddSourceRequestSchema, body);
      if (!deps.sources) fail('unavailable', 'Adding to your knowledge is not ready yet.');
      await deps.sources.add(kind, target, allowProtected === true);
      return json({ ok: true, sources: deps.sources.list() });
    }),
    route(DESKTOP_KNOWLEDGE_ROUTES.removeSource, 'desktop.knowledgeRemove', async ({ body }) => {
      const { id } = parse(knowledgeSourceRequestSchema, body);
      if (!deps.sources) fail('unavailable', 'Adding to your knowledge is not ready yet.');
      deps.sources.remove(id);
      return json({ ok: true, sources: deps.sources.list() });
    }),
    route(DESKTOP_KNOWLEDGE_ROUTES.rereadSource, 'desktop.knowledgeReread', async ({ body }) => {
      const { id } = parse(knowledgeSourceRequestSchema, body);
      if (!deps.sources) fail('unavailable', 'Adding to your knowledge is not ready yet.');
      void deps.sources.reread(id);
      return json({ ok: true, sources: deps.sources.list() });
    }),
  ];
}

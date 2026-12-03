import {
  BRAIN_DATA_ROUTES,
  BRAIN_DATA_SYNC_ROUTES,
  brainDataChangesRequestSchema,
  brainDataEditsRequestSchema,
  brainDataImportRequestSchema,
  brainOwnKnowledgeRequestSchema,
  BRAIN_OWN_DOC_CHARS,
  BRAIN_OWN_KNOWLEDGE_MAX,
} from '@protocol';
import { fail } from '../errors';
import { json } from '../http/server';
import type { Route } from '../http/server';
import type { DataStore } from './store';

/**
 * The paired extension sends his data in parts on his click (auth 'api', D7d), then keeps it current on its tick and
 * takes his edits from the Ava window (docs/desktop-port.md §3, "work").
 */
export function dataRoutes(deps: { store: DataStore; now: () => number }): Route[] {
  return [
    {
      method: 'POST',
      path: BRAIN_DATA_ROUTES.import,
      name: 'data.import',
      auth: 'api',
      rate: 'desktop',
      maxBodyBytes: 4_000_000,
      async handler({ body }) {
        const parsed = brainDataImportRequestSchema.safeParse(body);
        if (!parsed.success) fail('invalid', 'The request is not valid.');
        return json({ ok: true, count: deps.store.importPart(parsed.data, deps.now()) });
      },
    },
    {
      method: 'POST',
      path: BRAIN_DATA_SYNC_ROUTES.changes,
      name: 'data.changes',
      auth: 'api',
      rate: 'desktop',
      maxBodyBytes: 4_000_000,
      async handler({ body }) {
        const parsed = brainDataChangesRequestSchema.safeParse(body);
        if (!parsed.success) fail('invalid', 'The request is not valid.');
        return json({ ok: true, count: deps.store.applyChanges(parsed.data, deps.now()) });
      },
    },
    {
      method: 'POST',
      path: BRAIN_DATA_SYNC_ROUTES.edits,
      name: 'data.edits',
      auth: 'api',
      rate: 'desktop',
      async handler({ body }) {
        const parsed = brainDataEditsRequestSchema.safeParse(body);
        if (!parsed.success) fail('invalid', 'The request is not valid.');
        return json({ ok: true, ...deps.store.takeEdits(parsed.data.done, deps.now()) });
      },
    },
    {
      // The files and links he added in the app, for the extension's knowledge base (desktop-knowledge-memory, piece 3)
      method: 'POST',
      path: BRAIN_DATA_SYNC_ROUTES.own,
      name: 'data.own',
      auth: 'api',
      rate: 'desktop',
      async handler({ body }) {
        const parsed = brainOwnKnowledgeRequestSchema.safeParse(body);
        if (!parsed.success) fail('invalid', 'The request is not valid.');
        const { docs, complete } = deps.store.ownKnowledgeDocs(BRAIN_OWN_KNOWLEDGE_MAX);
        const texts = parsed.data.keys.flatMap(key => {
          const text = deps.store.ownKnowledgeText(key, BRAIN_OWN_DOC_CHARS);
          return text === null ? [] : [{ key, text }];
        });
        return json({ ok: true, docs, complete, texts });
      },
    },
  ];
}

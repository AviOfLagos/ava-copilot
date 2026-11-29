import { BRAIN_DATA_ROUTES, brainDataImportRequestSchema } from '@protocol';
import { fail } from '../errors';
import { json } from '../http/server';
import type { Route } from '../http/server';
import type { DataStore } from './store';

/** The paired extension sends his data in parts, on his click (auth 'api', D7d). */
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
        const { kind, first, items } = parsed.data;
        return json({ ok: true, count: deps.store.importPart(kind, first, items, deps.now()) });
      },
    },
  ];
}

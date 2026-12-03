import {
  DESKTOP_SETTINGS_ROUTES,
  SETTINGS_RECORDS,
  SETTINGS_ROUTES,
  desktopSettingsSetRequestSchema,
  settingsSyncRequestSchema,
} from '@protocol';
import type { SettingsRecord } from '@protocol';
import { fail } from '../errors';
import { json } from '../http/server';
import type { Route } from '../http/server';
import type { SettingsStore } from './store';

/**
 * The paired extension sends the records it changed and takes the newer ones (auth 'api'); the Ava window reads
 * them all and changes one at a time, on his click (auth 'desktop').
 */
export function settingsRoutes(deps: { store: SettingsStore; now: () => number }): Route[] {
  return [
    {
      method: 'POST',
      path: SETTINGS_ROUTES.sync,
      name: 'settings.sync',
      auth: 'api',
      rate: 'desktop',
      maxBodyBytes: 4_000_000,
      async handler({ body }) {
        // A record from a newer extension is skipped, not a reason to refuse the ones this Brain knows
        const parsed = settingsSyncRequestSchema.safeParse(knownRecordsOnly(body));
        if (!parsed.success) fail('invalid', 'The request is not valid.');
        const { records, since } = parsed.data;
        const lost: SettingsRecord[] = [];
        for (const record of records) {
          if (!deps.store.offer(record, deps.now())) lost.push(deps.store.get(record.name)!);
        }
        const changed = deps.store.changedSince(since);
        // A record that lost and was not written since is sent back too, so the extension takes the newer one
        const reply = [...changed, ...lost.filter(record => !changed.some(item => item.name === record.name))];
        return json({ records: reply, cursor: deps.store.cursor() });
      },
    },
    {
      method: 'POST',
      path: DESKTOP_SETTINGS_ROUTES.list,
      name: 'desktop.settings.list',
      auth: 'desktop',
      rate: 'desktop',
      async handler() {
        return json({ records: deps.store.all() });
      },
    },
    {
      method: 'POST',
      path: DESKTOP_SETTINGS_ROUTES.set,
      name: 'desktop.settings.set',
      auth: 'desktop',
      rate: 'desktop',
      maxBodyBytes: 1_000_000,
      async handler({ body }) {
        const parsed = desktopSettingsSetRequestSchema.safeParse(body);
        if (!parsed.success) {
          fail('invalid', parsed.error.issues[0]?.message ?? 'The request is not valid.');
        }
        return json({ record: deps.store.change(parsed.data.name, parsed.data.changes, parsed.data.base, deps.now()) });
      },
    },
  ];
}

/** The request with only the records whose names this Brain knows. */
function knownRecordsOnly(body: unknown): unknown {
  if (!body || typeof body !== 'object' || !Array.isArray((body as { records?: unknown }).records)) return body;
  const records = (body as { records: unknown[] }).records.filter(
    record =>
      !record ||
      typeof record !== 'object' ||
      (SETTINGS_RECORDS as readonly unknown[]).includes((record as { name?: unknown }).name),
  );
  return { ...body, records };
}

import {
  DESKTOP_WORK_ROUTES,
  desktopInboxSetRequestSchema,
  desktopPeopleRequestSchema,
  desktopTaskSetRequestSchema,
} from '@protocol';
import type { BrainDataKind, DesktopInboxItem, DesktopPerson, DesktopTask } from '@protocol';
import { fail } from '../errors';
import { json } from '../http/server';
import type { Route } from '../http/server';
import type { DataItem, DataStore } from './store';

/**
 * Inbox, Tasks and People in the Ava window (docs/desktop-port.md §3, "work"), read from Ava Brain's copy of his data
 * (auth 'desktop'). A change he makes here on an imported item waits for the extension, which applies it.
 */

// The window shows at most this many people at once; a search finds the rest
export const PEOPLE_SHOWN = 300;

const fact = (item: DataItem, key: string) => item.facts[key] ?? null;

export function inboxView(item: DataItem, pending: boolean): DesktopInboxItem {
  return {
    id: item.id,
    title: item.title,
    body: item.text,
    kind: fact(item, 'kind') ?? 'message',
    from: fact(item, 'from') ?? '',
    status: fact(item, 'status') ?? 'unread',
    priority: fact(item, 'priority') ?? 'normal',
    date: fact(item, 'date'),
    updatedAt: item.updatedAt,
    pending,
  };
}

export function taskView(item: DataItem, pending: boolean): DesktopTask {
  const status = fact(item, 'dropped') === 'yes' ? 'dropped' : fact(item, 'status') === 'done' ? 'done' : 'open';
  return {
    id: item.id,
    title: item.title,
    notes: item.text,
    status,
    doing: fact(item, 'status') === 'doing',
    due: fact(item, 'due'),
    owner: fact(item, 'owner'),
    doneOn: fact(item, 'doneOn'),
    from: fact(item, 'from'),
    source: item.source,
    updatedAt: item.updatedAt,
    pending,
  };
}

/** A person as the import wrote them: who they are, then a "Contacts:" line. */
export function personView(item: DataItem): DesktopPerson {
  const lines = item.text.split('\n');
  const contactLine = lines.find(line => line.startsWith('Contacts: '));
  return {
    id: item.id,
    name: item.title,
    about: lines
      .filter(line => line !== contactLine)
      .join('\n')
      .trim(),
    contacts: contactLine ? contactLine.slice('Contacts: '.length).split(', ').filter(Boolean) : [],
    aliases: item.aliases,
    lastSeen: fact(item, 'lastSeen'),
    updatedAt: item.updatedAt,
  };
}

function parse<T>(
  schema: { safeParse: (body: unknown) => { success: true; data: T } | { success: false } },
  body: unknown,
) {
  const parsed = schema.safeParse(body);
  if (!parsed.success) fail('invalid', 'The request is not valid.');
  return parsed.data;
}

export function workViewRoutes(deps: { store: DataStore; now: () => number }): Route[] {
  const { store, now } = deps;
  const freshness = (kind: BrainDataKind) => ({ importedAt: store.importedAt(kind), live: store.live(now()) });
  const route = (path: string, name: string, handler: Route['handler']): Route => ({
    method: 'POST',
    path,
    name,
    auth: 'desktop',
    rate: 'desktop',
    handler,
  });
  return [
    route(DESKTOP_WORK_ROUTES.inboxList, 'desktop.inbox', async () => {
      const items = store.list('inbox').map(item => inboxView(item, store.pending('inbox', item.id)));
      return json({
        ok: true,
        ...freshness('inbox'),
        items,
        unread: items.filter(item => item.status === 'unread').length,
        approvals: items.filter(item => item.kind === 'approval' && item.status !== 'done').length,
      });
    }),
    route(DESKTOP_WORK_ROUTES.inboxSet, 'desktop.inboxSet', async ({ body }) => {
      const request = parse(desktopInboxSetRequestSchema, body);
      const item = store.requestEdit({ kind: 'inbox', status: request.status }, request.id, now());
      return json({ ok: true, item: inboxView(item, store.pending('inbox', item.id)) });
    }),
    route(DESKTOP_WORK_ROUTES.inboxReadAll, 'desktop.inboxReadAll', async () => {
      // Each one is his edit, as one click on it would be; the extension takes them in batches
      let marked = 0;
      for (const item of store.list('inbox')) {
        if (item.facts.status !== 'unread') continue;
        store.requestEdit({ kind: 'inbox', status: 'read' }, item.id, now());
        marked += 1;
      }
      return json({ ok: true, marked });
    }),
    route(DESKTOP_WORK_ROUTES.tasksList, 'desktop.tasks', async () =>
      json({
        ok: true,
        ...freshness('tasks'),
        tasks: store.list('tasks').map(item => taskView(item, store.pending('tasks', item.id))),
      }),
    ),
    route(DESKTOP_WORK_ROUTES.tasksSet, 'desktop.tasksSet', async ({ body }) => {
      const request = parse(desktopTaskSetRequestSchema, body);
      const item = store.requestEdit({ kind: 'tasks', status: request.status }, request.id, now());
      return json({ ok: true, task: taskView(item, store.pending('tasks', item.id)) });
    }),
    route(DESKTOP_WORK_ROUTES.peopleList, 'desktop.people', async ({ body }) => {
      const { query } = parse(desktopPeopleRequestSchema, body ?? {});
      const found = query.trim()
        ? store.search('people', query, PEOPLE_SHOWN)
        : store.list('people', PEOPLE_SHOWN).sort((a, b) => a.title.localeCompare(b.title));
      return json({ ok: true, ...freshness('people'), people: found.map(personView), total: store.count('people') });
    }),
  ];
}

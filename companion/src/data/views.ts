import {
  DESKTOP_WORK_ROUTES,
  desktopInboxSetRequestSchema,
  desktopPeopleRequestSchema,
  desktopTaskSetRequestSchema,
  desktopTasksRequestSchema,
  desktopWorkMoveRequestSchema,
} from '@protocol';
import type {
  BrainDataKind,
  DesktopInboxItem,
  DesktopPerson,
  DesktopTask,
  DesktopWorkMoveRequest,
  WorkspacesChange,
} from '@protocol';
import { fail } from '../errors';
import { json } from '../http/server';
import type { Route } from '../http/server';
import type { MeetingStore } from '../meetings/store';
import type { WaitingInteraction } from '../interactions/store';
import { inWorkspace } from './store';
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
    ...(fact(item, 'chatId') ? { chatId: fact(item, 'chatId')! } : {}),
    ...(fact(item, 'place') ? { place: fact(item, 'place')!.slice(0, 40) } : {}),
  };
}

// A request waiting in a chat, as an Inbox row (#434): answered in its chat, never here
export const WAITING_PREFIX = 'int:';
const WAITING_TITLES: Record<WaitingInteraction['kind'], string> = {
  approval: 'Ava waits for your OK',
  question: 'Ava has a question',
  handover: 'Ava needs you in the browser',
};
// A question whose turn ended unanswered (#434): a row of its own, so the window raises one reminder for it
export const PARKED_SUFFIX = ':still';
export function waitingView(item: WaitingInteraction): DesktopInboxItem {
  return {
    id: `${WAITING_PREFIX}${item.id}${item.parked ? PARKED_SUFFIX : ''}`,
    title: item.parked ? 'Ava is still waiting for your answer' : WAITING_TITLES[item.kind],
    body: `${item.title}\n\nAnswer it in the chat.`,
    kind: 'request',
    from: 'Ava',
    status: 'unread',
    priority: 'high',
    date: null,
    updatedAt: item.createdAt,
    pending: false,
    chatId: item.chatId,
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
    ...(status === 'dropped' && fact(item, 'expired') === 'yes' ? { expired: true } : {}),
    from: fact(item, 'from'),
    source: item.source,
    updatedAt: item.updatedAt,
    pending,
    workspaceIds: item.workspaceIds,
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
    workspaceIds: item.workspaceIds,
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

/**
 * One person, task, note or meeting into another workspace, or back to General (#429). It shows there at once. A task,
 * a note or a meeting from the browser going into a workspace is also handed to the browser as his `item-move`, as the
 * workspace screens do; a person, or a move back to General, has no such move there, so Ava Brain keeps it.
 */
export function moveItem(
  deps: {
    store: DataStore;
    meetings?: Pick<MeetingStore, 'get' | 'place' | 'browserWorkspace'>;
    queue?: (change: WorkspacesChange) => void;
  },
  request: DesktopWorkMoveRequest,
  at: number,
): { workspaceIds: string[]; handedOver: boolean } {
  const { kind, id, to } = request;
  if (kind === 'meetings') {
    if (!deps.meetings) fail('unavailable', 'Meetings are not in Ava Brain yet.');
    const meeting = deps.meetings.get(id);
    if (!meeting) fail('not_found', 'That meeting is no longer in Ava Brain.');
    const handedOver = Boolean(to && deps.queue);
    if (to && deps.queue) {
      deps.queue({ kind: 'item-move', ref: { kind: 'meeting', id }, from: deps.meetings.browserWorkspace(id), to });
    }
    const placed = deps.meetings.place(id, to, handedOver, at);
    return { workspaceIds: placed.workspaceId ? [placed.workspaceId] : [], handedOver };
  }
  const item = deps.store.get(kind, id);
  if (!item) fail('not_found', 'That is not in Ava Brain any more: the list may be out of date.');
  const ref = kind === 'tasks' ? 'task' : kind === 'knowledge' ? 'kb' : null;
  const handedOver = Boolean(to && ref && item.source === 'import' && deps.queue);
  if (handedOver && ref && to) {
    deps.queue!({ kind: 'item-move', ref: { kind: ref, id }, from: deps.store.browserPlace(kind, id)[0] ?? null, to });
  }
  const placed = deps.store.place(kind, id, to ? [to] : [], handedOver, at);
  return { workspaceIds: placed.workspaceIds ?? [], handedOver };
}

export function workViewRoutes(deps: {
  store: DataStore;
  now: () => number;
  meetings?: Pick<MeetingStore, 'get' | 'place' | 'browserWorkspace'>;
  // His change for the extension's workspaces (WorkspacesStore.queue)
  queue?: (change: WorkspacesChange) => void;
  // Her requests waiting in a chat (#434)
  waiting?: () => WaitingInteraction[];
}): Route[] {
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
      const kept = store.list('inbox').map(item => inboxView(item, store.pending('inbox', item.id)));
      let asks: DesktopInboxItem[] = [];
      try {
        asks = (deps.waiting?.() ?? []).map(waitingView);
      } catch {
        // The Inbox still shows what it keeps
      }
      const items = [...asks, ...kept];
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
      if (request.id.startsWith(WAITING_PREFIX)) fail('invalid', 'Answer it in its chat: it closes there.');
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
    route(DESKTOP_WORK_ROUTES.tasksList, 'desktop.tasks', async ({ body }) => {
      const { workspace } = parse(desktopTasksRequestSchema, body ?? {});
      return json({
        ok: true,
        ...freshness('tasks'),
        tasks: store
          .list('tasks')
          .filter(item => inWorkspace(item, workspace))
          .map(item => taskView(item, store.pending('tasks', item.id))),
      });
    }),
    route(DESKTOP_WORK_ROUTES.tasksSet, 'desktop.tasksSet', async ({ body }) => {
      const request = parse(desktopTaskSetRequestSchema, body);
      const item = store.requestEdit({ kind: 'tasks', status: request.status }, request.id, now());
      return json({ ok: true, task: taskView(item, store.pending('tasks', item.id)) });
    }),
    route(DESKTOP_WORK_ROUTES.peopleList, 'desktop.people', async ({ body }) => {
      const { query, workspace } = parse(desktopPeopleRequestSchema, body ?? {});
      const here = (item: DataItem) => inWorkspace(item, workspace);
      const found = query.trim()
        ? store.search('people', query, PEOPLE_SHOWN, here)
        : store
            .list('people')
            .filter(here)
            .sort((a, b) => a.title.localeCompare(b.title))
            .slice(0, PEOPLE_SHOWN);
      const total = workspace === undefined ? store.count('people') : store.list('people').filter(here).length;
      return json({ ok: true, ...freshness('people'), people: found.map(personView), total });
    }),
    route(DESKTOP_WORK_ROUTES.move, 'desktop.workMove', async ({ body }) => {
      const request = parse(desktopWorkMoveRequestSchema, body);
      return json({ ok: true, ...moveItem(deps, request, now()) });
    }),
  ];
}

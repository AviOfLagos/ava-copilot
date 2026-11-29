import {
  BRAIN_DATA_KIND_MAX,
  BRAIN_DATA_PART_BYTES,
  BRAIN_DATA_PART_MAX,
  BRAIN_DATA_TEXT_MAX,
} from '@src/shared/lib/protocol/companion';
import type { BrainDataImportRequest, BrainDataItem, BrainDataKind } from '@src/shared/lib/protocol/companion';
import type { InboxItem, KnowledgeChunk, KnowledgeItem, Person, Task } from '@extension/storage';

/**
 * His knowledge, people, tasks and Inbox copied into Ava Brain's store, on his click only (docs/desktop-app.md §7.9,
 * D7d), so Ava answers about them with Chrome quit. The newest of each kind go, in parts; the first part of a kind
 * replaces what the last import brought. Nothing here runs on a timer.
 */

const cut = (text: string, max: number) => (text.length > max ? text.slice(0, max) : text);
const facts = (entries: Record<string, string | number | null | undefined>) =>
  Object.fromEntries(
    Object.entries(entries)
      .filter(([, value]) => value !== null && value !== undefined && value !== '')
      .map(([key, value]) => [key, cut(String(value), 300)]),
  );
const day = (at: number | undefined) => (at ? new Date(at).toISOString().slice(0, 10) : undefined);
const aliases = (values: (string | undefined)[]) =>
  [
    ...new Set(values.filter((value): value is string => Boolean(value?.trim())).map(value => cut(value.trim(), 200))),
  ].slice(0, 30);

/** A knowledge item with its text: its chunks in order, cut to the size Ava Brain keeps. */
export function knowledgeItem(item: KnowledgeItem, chunks: readonly KnowledgeChunk[]): BrainDataItem {
  const text = [...chunks]
    .sort((a, b) => a.index - b.index)
    .map(chunk => chunk.text)
    .join('\n');
  return {
    id: cut(item.id, 200),
    title: cut(item.title || item.url || 'Untitled', 300),
    text: cut(text, BRAIN_DATA_TEXT_MAX),
    facts: facts({ from: item.sourceType, url: item.url, date: day(item.sourceDate) }),
    aliases: [],
    updatedAt: item.updatedAt,
  };
}

export function personItem(person: Person): BrainDataItem {
  const contacts = [
    ...person.emails,
    ...person.phones,
    ...person.handles.map(handle => `${handle.kind}: ${handle.value}`),
  ];
  return {
    id: cut(person.id, 200),
    title: cut(person.name, 300),
    text: cut(
      [person.about ?? '', contacts.length ? `Contacts: ${contacts.join(', ')}` : ''].filter(Boolean).join('\n'),
      BRAIN_DATA_TEXT_MAX,
    ),
    facts: facts({ lastSeen: day(person.lastSeenAt) }),
    aliases: aliases([
      ...person.aliases.map(alias => alias.text),
      ...person.emails,
      ...person.phones,
      ...person.handles.map(handle => handle.value),
    ]),
    updatedAt: person.updatedAt,
  };
}

export function taskItem(task: Task): BrainDataItem {
  return {
    id: cut(task.id, 200),
    title: cut(task.title, 300),
    text: cut(task.detail ?? '', BRAIN_DATA_TEXT_MAX),
    // Ava Brain's statuses: an open task is to do; a dropped one is done with, and says so
    facts: facts({
      status: task.status === 'open' ? 'todo' : 'done',
      dropped: task.status === 'dropped' ? 'yes' : undefined,
      due: task.due ?? task.dueText,
      owner: task.ownerName,
      doneOn: day(task.doneAt),
    }),
    aliases: [],
    updatedAt: task.updatedAt,
  };
}

export function inboxItem(item: InboxItem): BrainDataItem {
  return {
    id: cut(item.id, 200),
    title: cut(item.title, 300),
    text: cut(item.body, BRAIN_DATA_TEXT_MAX),
    facts: facts({
      kind: item.kind,
      from: item.source,
      status: item.status,
      priority: item.priority,
      date: day(item.createdAt),
    }),
    aliases: [],
    updatedAt: item.updatedAt,
  };
}

/** The newest of a kind, as many as Ava Brain keeps. */
export function newest<T extends { updatedAt: number }>(items: readonly T[]): T[] {
  return [...items].sort((a, b) => b.updatedAt - a.updatedAt).slice(0, BRAIN_DATA_KIND_MAX);
}

/** Each kind's items, newest first, made one at a time so a large knowledge base is never all in memory. */
export type BrainImportSource = Record<BrainDataKind, () => AsyncIterable<BrainDataItem>>;

export type BrainImportCounts = Record<BrainDataKind, number>;

const encoder = new TextEncoder();

/**
 * Sends each kind in parts of at most BRAIN_DATA_PART_MAX items and BRAIN_DATA_PART_BYTES of JSON (texts of three-byte
 * characters are three times their length). The last part, empty for an empty kind, tells Ava Brain to swap the kind in.
 */
export async function importIntoBrain(
  source: BrainImportSource,
  send: (part: BrainDataImportRequest) => Promise<{ count: number }>,
  newId: () => string = () => crypto.randomUUID(),
): Promise<BrainImportCounts> {
  const counts = { knowledge: 0, people: 0, tasks: 0, inbox: 0 } as BrainImportCounts;
  for (const kind of ['knowledge', 'people', 'tasks', 'inbox'] as const) {
    const importId = newId();
    let first = true;
    let items: BrainDataItem[] = [];
    let bytes = 0;
    let taken = 0;
    for await (const item of source[kind]()) {
      if (taken >= BRAIN_DATA_KIND_MAX) break;
      const size = encoder.encode(JSON.stringify(item)).length + 1;
      if (items.length && (items.length >= BRAIN_DATA_PART_MAX || bytes + size > BRAIN_DATA_PART_BYTES)) {
        await send({ kind, importId, first, last: false, items });
        first = false;
        items = [];
        bytes = 0;
      }
      items.push(item);
      bytes += size;
      taken += 1;
    }
    counts[kind] = (await send({ kind, importId, first, last: true, items })).count;
  }
  return counts;
}

/** The newest first, as many as Ava Brain keeps, each made into an item as it is read. */
export async function* each<T, R>(records: readonly T[], make: (record: T) => R | Promise<R>): AsyncIterable<R> {
  for (const record of records) yield await make(record);
}

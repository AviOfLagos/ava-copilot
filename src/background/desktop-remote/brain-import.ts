import {
  BRAIN_DATA_KINDS,
  BRAIN_DATA_KIND_MAX,
  BRAIN_DATA_PART_BYTES,
  BRAIN_DATA_PART_MAX,
  BRAIN_DATA_TEXT_MAX,
} from '@src/shared/lib/protocol/companion';
import type {
  BrainDataChangesRequest,
  BrainDataEdit,
  BrainDataEditsReply,
  BrainDataImportRequest,
  BrainDataItem,
  BrainDataKind,
} from '@src/shared/lib/protocol/companion';
import type { InboxItem, KnowledgeChunk, KnowledgeItem, Person, Task } from '@extension/storage';

/**
 * His knowledge, people, tasks and Inbox copied into Ava Brain's store, on his click only (docs/desktop-app.md §7.9,
 * D7d), so Ava answers about them with Chrome quit. The newest of each kind go, in parts; the first part of a kind
 * replaces what the last import brought.
 *
 * After that first click, `BrainDataSync` keeps Ava Brain's copy current on the paired tick (docs/desktop-port.md §3,
 * "work"): what changed since the last tick, by updatedAt, and every id when the set of ids changed, so deletions go
 * too. His edits in the Ava window come back the same way and are applied through the extension's own stores.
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
    workspaceIds: item.workspaceId ? [item.workspaceId] : [],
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
    workspaceIds: [...new Set(person.workspaceIds ?? [])].slice(0, 20),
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
      // Dropped by Ava because its time passed (#460)
      expired: task.status === 'dropped' && task.expiredAt ? 'yes' : undefined,
      due: task.due ?? task.dueText,
      owner: task.ownerName,
      doneOn: day(task.doneAt),
      from: task.source?.kind,
    }),
    aliases: [],
    updatedAt: task.updatedAt,
    workspaceIds: task.workspaceId ? [task.workspaceId] : [],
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
    workspaceIds: [],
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

// ── Kept current on the paired tick ─────────────────────────────────────────────────────────────────────────────────

// How often Ava Brain's copy is brought up to date (more often while a backlog is being sent)
export const BRAIN_DATA_SYNC_MS = 10_000;
// Parts of one kind sent in one tick, so a large first catch-up does not hold the tick
const PARTS_PER_TICK = 5;

export interface BrainDataCursor {
  at: number;
  id: string;
}

export interface BrainDataSyncState {
  // Where each kind was sent up to; null until his first import (nothing is sent before his click)
  cursors: Record<BrainDataKind, BrainDataCursor> | null;
  // The ids Ava Brain was last told about, as a hash
  keepHash: Partial<Record<BrainDataKind, string>>;
  // His edits taken from Ava Brain and applied (or refused), to say so next time
  done: { id: string; applied: boolean }[];
}

export const DEFAULT_BRAIN_DATA_SYNC: BrainDataSyncState = { cursors: null, keepHash: {}, done: [] };

export interface BrainDataSyncDeps {
  getState: () => Promise<BrainDataSyncState>;
  setState: (state: BrainDataSyncState) => Promise<unknown>;
  // Items changed after the cursor, oldest first (by updatedAt, then id), at most `limit`
  changed: (kind: BrainDataKind, after: BrainDataCursor, limit: number) => Promise<BrainDataItem[]>;
  // Every id of the kind Ava Brain keeps: the newest BRAIN_DATA_KIND_MAX
  ids: (kind: BrainDataKind) => Promise<string[]>;
  sendChanges: (change: BrainDataChangesRequest) => Promise<{ count: number }>;
  takeEdits: (done: BrainDataSyncState['done']) => Promise<BrainDataEditsReply>;
  // Applies his edit through the extension's own store; false when the item is gone
  apply: (edit: BrainDataEdit) => Promise<boolean>;
  now: () => number;
}

/** A short hash of a list of ids (FNV-1a), to tell whether the set changed without keeping it. */
export function idsHash(ids: readonly string[]): string {
  let hash = 0x811c9dc5;
  for (const id of [...ids].sort()) {
    for (let index = 0; index < id.length; index += 1) {
      hash ^= id.charCodeAt(index);
      hash = Math.imul(hash, 0x01000193) >>> 0;
    }
    hash ^= 0x0a;
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return `${ids.length}:${hash.toString(16)}`;
}

/** The items that fit one part, in the order given. */
export function fitPart(items: readonly BrainDataItem[]): BrainDataItem[] {
  const part: BrainDataItem[] = [];
  let bytes = 0;
  for (const item of items.slice(0, BRAIN_DATA_PART_MAX)) {
    const size = encoder.encode(JSON.stringify(item)).length + 1;
    if (part.length && bytes + size > BRAIN_DATA_PART_BYTES) break;
    part.push(item);
    bytes += size;
  }
  return part;
}

// A write younger than this may still be committing: it waits for the next tick, so the cursor never passes it
export const BRAIN_DATA_SETTLE_MS = 2000;
// When this Mac's clock went back behind a cursor, it starts again this far before now
const CLOCK_BACK_MS = 60_000;

const cursorsAt = (at: number) =>
  Object.fromEntries(BRAIN_DATA_KINDS.map(kind => [kind, { at, id: '' }])) as Record<BrainDataKind, BrainDataCursor>;

export class BrainDataSync {
  private lastAt = 0;
  private running: Promise<void> | null = null;
  // Changed by an import: a round that began before it writes nothing more
  private generation = 0;
  private held = false;

  constructor(private readonly deps: BrainDataSyncDeps) {}

  /** His import begins: rounds stop, and one still running writes nothing more. */
  async begin(): Promise<void> {
    this.held = true;
    this.generation += 1;
    await this.running?.catch(() => undefined);
  }

  /** The import did not finish: rounds go on from where they were. */
  release(): void {
    this.held = false;
  }

  /** After his click imported everything: changes from when the import began on are sent from now on. */
  async started(at: number): Promise<void> {
    this.generation += 1;
    await this.running?.catch(() => undefined);
    const state = await this.deps.getState();
    // The import sent the ids as they were: the next tick says them again
    await this.deps.setState({ ...state, cursors: cursorsAt(at), keepHash: {} });
    this.held = false;
  }

  /** One round, at most every BRAIN_DATA_SYNC_MS (`force`: now). Throws when Ava Brain did not answer. */
  tick(force = false): Promise<void> {
    if (this.running) return this.running;
    if (this.held) return Promise.resolve();
    if (!force && this.deps.now() - this.lastAt < BRAIN_DATA_SYNC_MS) return Promise.resolve();
    this.running = this.round(this.generation).finally(() => {
      this.running = null;
    });
    return this.running;
  }

  private async round(generation: number): Promise<void> {
    // An import began meanwhile: its own state wins, this round stops
    const save = async (next: BrainDataSyncState) => {
      if (generation !== this.generation) return false;
      await this.deps.setState(next);
      return true;
    };
    let state = await this.deps.getState();
    const reply = await this.deps.takeEdits(state.done);
    state = { ...state, done: [] };
    if (!(await save(state))) return;
    this.lastAt = this.deps.now();
    if (!reply.imported) {
      // Never imported, or a new or reset Ava Brain: nothing goes until his click
      if (state.cursors) await save({ ...DEFAULT_BRAIN_DATA_SYNC });
      return;
    }
    // An import made by an older version still counts: from the start
    if (!state.cursors) state = { ...state, cursors: cursorsAt(0) };
    for (const edit of reply.edits) {
      // A failure (not "gone") is left unanswered: Ava Brain hands the edit over again
      const applied = await this.deps.apply(edit).catch(() => null);
      if (applied === null) continue;
      state = { ...state, done: [...state.done, { id: edit.id, applied }] };
      if (!(await save(state))) return;
    }
    const now = this.deps.now();
    let backlog = false;
    for (const kind of BRAIN_DATA_KINDS) {
      for (let parts = 0; parts < PARTS_PER_TICK; parts += 1) {
        let cursor = state.cursors![kind];
        if (cursor.at > now) cursor = { at: now - CLOCK_BACK_MS, id: '' };
        const fetched = await this.deps.changed(kind, cursor, BRAIN_DATA_PART_MAX);
        const settled = fetched.filter(item => item.updatedAt <= now - BRAIN_DATA_SETTLE_MS);
        const items = fitPart(settled);
        const ids = await this.deps.ids(kind);
        const hash = idsHash(ids);
        const keep = hash === state.keepHash[kind] ? null : ids;
        if (!items.length && !keep) break;
        await this.deps.sendChanges({ kind, items, keep });
        const last = items.at(-1);
        state = {
          ...state,
          cursors: { ...state.cursors!, [kind]: last ? { at: last.updatedAt, id: last.id } : cursor },
          keepHash: { ...state.keepHash, [kind]: hash },
        };
        if (!(await save(state))) return;
        // All of it sent: this kind is done for now
        if (items.length === fetched.length && fetched.length < BRAIN_DATA_PART_MAX) break;
        // Only young writes left: they go next tick
        if (settled.length < fetched.length && items.length === settled.length) break;
        if (parts === PARTS_PER_TICK - 1) backlog = true;
      }
    }
    // More to send: the next tick goes on at once
    if (backlog) this.lastAt = 0;
  }
}

/** Whether a record comes after the cursor, in the order changes are sent (updatedAt, then id). */
export const afterCursor = (record: { updatedAt: number; id: string }, cursor: BrainDataCursor) =>
  record.updatedAt > cursor.at || (record.updatedAt === cursor.at && record.id > cursor.id);

export const byCursorOrder = (a: { updatedAt: number; id: string }, b: { updatedAt: number; id: string }) =>
  a.updatedAt - b.updatedAt || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

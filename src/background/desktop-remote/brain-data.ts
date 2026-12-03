// His data kept current in Ava Brain after his first import, and his edits from the Ava window applied here
// (docs/desktop-port.md §3, "work"). The logic is in ./brain-import.ts; this file only wires it to the stores.
import type { Table } from 'dexie';
import { db, taskStore } from '@extension/storage';
import type { InboxItem } from '@extension/storage';
import { createStorage } from '@extension/storage/lib/base/base';
import { StorageEnum } from '@extension/storage/lib/base/enums';
import { BRAIN_DATA_KIND_MAX } from '@src/shared/lib/protocol/companion';
import type { BrainDataEdit, BrainDataItem, BrainDataKind } from '@src/shared/lib/protocol/companion';
import { companionClient } from '../companion/client';
import { markDone, markRead, markUnread } from '../inbox/store';
import {
  BrainDataSync,
  DEFAULT_BRAIN_DATA_SYNC,
  afterCursor,
  byCursorOrder,
  inboxItem,
  knowledgeItem,
  personItem,
  taskItem,
} from './brain-import';
import { isFromBrain } from './brain-knowledge-sync';
import type { BrainDataCursor, BrainDataSyncState } from './brain-import';

const stateStorage = createStorage<BrainDataSyncState>('brain-data-sync', DEFAULT_BRAIN_DATA_SYNC, {
  storageEnum: StorageEnum.Local,
  liveUpdate: false,
});

/** Records of a kind changed after the cursor, oldest first; read by the updatedAt index where there is one. */
async function changed(kind: BrainDataKind, after: BrainDataCursor, limit: number): Promise<BrainDataItem[]> {
  const take = <T extends { updatedAt: number; id: string }>(records: T[]) =>
    records
      .filter(record => afterCursor(record, after))
      .sort(byCursorOrder)
      .slice(0, limit);
  // In index order (updatedAt, then id), so the first `limit` after the cursor are the ones to send
  const since = <T extends { updatedAt: number; id: string }>(
    table: Table<T, string>,
    keep: (record: T) => boolean = () => true,
  ) =>
    table
      .where('updatedAt')
      .aboveOrEqual(after.at)
      .filter(record => afterCursor(record, after) && keep(record))
      .limit(limit)
      .toArray()
      .then(take);
  if (kind === 'knowledge') {
    // What came from Ava Brain (files and links he added in the app) is never sent back to it
    const items = await since(db.kbItems, item => !isFromBrain(item));
    const out: BrainDataItem[] = [];
    // Each item's chunks read on their own
    for (const item of items)
      out.push(knowledgeItem(item, await db.kbChunks.where('itemId').equals(item.id).toArray()));
    return out;
  }
  if (kind === 'people') return (await since(db.people)).map(personItem);
  if (kind === 'tasks') return (await since(db.tasks)).map(taskItem);
  // The Inbox has no updatedAt index; it stays small (done items are pruned)
  return take((await db.inbox.filter((item: InboxItem) => item.updatedAt >= after.at).toArray()) as InboxItem[]).map(
    inboxItem,
  );
}

/** The ids Ava Brain keeps: the newest of each kind. */
async function ids(kind: BrainDataKind): Promise<string[]> {
  if (kind === 'inbox') {
    const all = (await db.inbox.toArray()) as InboxItem[];
    return all
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .slice(0, BRAIN_DATA_KIND_MAX)
      .map(item => item.id.slice(0, 200));
  }
  if (kind === 'knowledge') {
    const keys = await db.kbItems
      .orderBy('updatedAt')
      .reverse()
      .filter(item => !isFromBrain(item))
      .limit(BRAIN_DATA_KIND_MAX)
      .primaryKeys();
    return keys.map(key => String(key).slice(0, 200));
  }
  const table = kind === 'people' ? db.people : db.tasks;
  const keys = await table.orderBy('updatedAt').reverse().limit(BRAIN_DATA_KIND_MAX).primaryKeys();
  return keys.map(key => String(key).slice(0, 200));
}

/** His edit, made in the window, as the same call his click on the panel makes. False: the item is gone. */
async function apply(edit: BrainDataEdit): Promise<boolean> {
  if (edit.kind === 'tasks') {
    const task = await db.tasks.get(edit.itemId);
    // Gone, or changed in the browser after his edit in the window: the newer one stands
    if (!task || task.updatedAt > edit.at) return false;
    await taskStore.setStatus(edit.itemId, edit.status, 'avi');
    return true;
  }
  const item = await db.inbox.get(edit.itemId);
  if (!item || item.updatedAt > edit.at) return false;
  // An approval is answered on its own card, never marked done from the window
  if (item.kind === 'approval' && item.status !== 'done' && edit.status === 'done') return false;
  if (edit.status === 'done') return markDone(edit.itemId);
  if (edit.status === 'read') return markRead(edit.itemId);
  return markUnread(edit.itemId);
}

export const brainDataSync = new BrainDataSync({
  getState: async () => ({ ...DEFAULT_BRAIN_DATA_SYNC, ...(await stateStorage.get()) }),
  setState: state => stateStorage.set(state),
  changed,
  ids,
  sendChanges: change => companionClient.dataChanges(change),
  takeEdits: done => companionClient.dataEdits(done),
  apply,
  now: Date.now,
});

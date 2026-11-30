// His meeting notes kept current in Ava Brain for the Ava window (docs/desktop-port.md §3, wave 2 "meetings"). The
// logic is in ./meetings-sync.ts; this file only wires it to the stores.
import { db, workspaceStore } from '@extension/storage';
import type { MeetingRecord, TaskStatus } from '@extension/storage';
import { createStorage } from '@extension/storage/lib/base/base';
import { StorageEnum } from '@extension/storage/lib/base/enums';
import { companionClient } from '../companion/client';
import { DEFAULT_MEETINGS_SYNC, MeetingsSync } from './meetings-sync';
import type { MeetingsSyncState } from './meetings-sync';

const stateStorage = createStorage<MeetingsSyncState>('brain-meetings-sync', DEFAULT_MEETINGS_SYNC, {
  storageEnum: StorageEnum.Local,
  liveUpdate: false,
});

export const meetingsSync = new MeetingsSync({
  getState: async () => ({ ...DEFAULT_MEETINGS_SYNC, ...(await stateStorage.get()) }),
  setState: state => stateStorage.set(state),
  // By the status index: a meeting still recording is never read here
  meetings: () => db.meetings.where('status').anyOf('done', 'failed').toArray() as Promise<MeetingRecord[]>,
  taskStatuses: async ids => {
    const tasks = await db.tasks.bulkGet(ids);
    return new Map<string, TaskStatus>(tasks.flatMap(task => (task ? [[task.id, task.status] as const] : [])));
  },
  segments: meetingId => db.segments.where('meetingId').equals(meetingId).toArray(),
  workspaceNames: async () => new Map((await workspaceStore.list()).map(item => [item.id, item.name])),
  send: change => companionClient.meetingsChanges(change),
  now: Date.now,
});

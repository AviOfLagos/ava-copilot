import { StorageEnum } from '../base/enums';
import { createStorage } from '../base/base';
import { AUDIENCE_ACCOUNTS_MAX, AUDIENCE_DNE_MAX, AUDIENCE_LOG_MAX, AUDIENCE_PLAN_KEPT } from './types';
import type { AudienceState, WorkspaceAudience } from './types';

/** Starting values: off, Confirm, X only, a person's pace, 09:00–18:00 on weekdays. */
export function emptyAudience(workspaceId: string, now = 0): WorkspaceAudience {
  return {
    workspaceId,
    enabled: false,
    agentId: null,
    description: '',
    profile: { roles: [], orgs: [], signals: [], exclude: [], searches: [] },
    platforms: ['x'],
    freeFire: false,
    caps: { followsPerHour: 3, followsPerDay: 20, likesPerDay: 30, repliesPerDay: 8, readsPerDay: 40 },
    hours: { start: 9, end: 18, days: [1, 2, 3, 4, 5] },
    stopped: null,
    style: {
      approved: 0,
      edited: 0,
      rejected: 0,
      minChars: 0,
      maxChars: 0,
      questionShare: 0,
      emoji: false,
      samples: [],
      resetAt: now,
    },
    doNotEngage: [],
    accounts: [],
    plan: [],
    log: [],
    searchIndex: 0,
    running: null,
    failures: 0,
    updatedAt: now,
  };
}

/** Trims the lists to their limits: oldest log lines, finished plan items and least useful queued people go first. */
// His own entries are kept first; the oldest of the rest go
function trimList(list: WorkspaceAudience['doNotEngage']): WorkspaceAudience['doNotEngage'] {
  if (list.length <= AUDIENCE_DNE_MAX) return list;
  const his = list.filter(entry => entry.reason === 'avi').slice(-AUDIENCE_DNE_MAX);
  const room = AUDIENCE_DNE_MAX - his.length;
  const rest = room > 0 ? list.filter(entry => entry.reason !== 'avi').slice(-room) : [];
  return [...his, ...rest];
}

export function trimAudience(audience: WorkspaceAudience): WorkspaceAudience {
  const log = audience.log.slice(-AUDIENCE_LOG_MAX);
  const open = audience.plan.filter(item => ['waiting', 'approved', 'running'].includes(item.status));
  const closed = audience.plan.filter(item => !open.includes(item)).slice(-AUDIENCE_PLAN_KEPT);
  let accounts = audience.accounts;
  if (accounts.length > AUDIENCE_ACCOUNTS_MAX) {
    // Only the lowest-scored queued go: engaged, planned, skipped and listed people are kept (never twice needs them)
    const keep = accounts.filter(item => item.status !== 'queued');
    const rest = accounts
      .filter(item => item.status === 'queued')
      .sort((a, b) => b.score - a.score)
      .slice(0, Math.max(0, AUDIENCE_ACCOUNTS_MAX - keep.length));
    accounts = [...keep, ...rest];
  }
  return {
    ...audience,
    log,
    plan: [...closed, ...open],
    accounts,
    doNotEngage: trimList(audience.doNotEngage),
  };
}

const storage = createStorage<AudienceState>(
  'audience',
  { workspaces: {} },
  { storageEnum: StorageEnum.Local, liveUpdate: true },
);

// One change at a time, each on what the one before wrote (see rounds/index.ts)
let queue: Promise<unknown> = Promise.resolve();
function serial<T>(work: () => Promise<T>): Promise<T> {
  const next = queue.then(work, work);
  queue = next.catch(() => undefined);
  return next;
}

export const audienceStore = {
  async all(): Promise<AudienceState> {
    const state = await storage.get();
    return { workspaces: { ...(state?.workspaces ?? {}) } };
  },

  async get(workspaceId: string): Promise<WorkspaceAudience> {
    const state = await storage.get();
    return { ...emptyAudience(workspaceId), ...(state?.workspaces?.[workspaceId] ?? {}) };
  },

  /** Changes one workspace's record. The change gets a fresh copy and returns the new record. */
  update(workspaceId: string, change: (audience: WorkspaceAudience) => WorkspaceAudience): Promise<WorkspaceAudience> {
    return serial(async () => {
      const state = (await storage.get()) ?? { workspaces: {} };
      const current = { ...emptyAudience(workspaceId), ...(state.workspaces?.[workspaceId] ?? {}) };
      const next = trimAudience({ ...change(structuredClone(current)), workspaceId });
      await storage.set({ workspaces: { ...(state.workspaces ?? {}), [workspaceId]: next } });
      return next;
    });
  },

  /** Forgets a workspace's record (the workspace was deleted). */
  remove(workspaceId: string): Promise<void> {
    return serial(async () => {
      const state = (await storage.get()) ?? { workspaces: {} };
      const workspaces = { ...(state.workspaces ?? {}) };
      delete workspaces[workspaceId];
      await storage.set({ workspaces });
    });
  },

  subscribe: storage.subscribe,
};

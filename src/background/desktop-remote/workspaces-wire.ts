import {
  audienceStore,
  growthStore,
  placementStorage,
  productStore,
  shiftDay,
  utcDay,
  workspacePlacement,
  workspaceStore,
} from '@extension/storage';
import type { ProductProfile } from '@extension/storage';
import { createStorage } from '@extension/storage/lib/base/base';
import { StorageEnum } from '@extension/storage/lib/base/enums';
import type { MirrorGrowth } from '@src/shared/lib/protocol/companion';
import { MIRROR_GROWTH_DAYS } from '@src/shared/lib/protocol/companion';
import { applyAudienceChange, audienceMirror } from '../audience/app';
import { audienceCommandDeps } from '../audience/live';
import { companionClient } from '../companion/client';
import { queryMetric } from '../growth/query';
import { reasonText } from '../growth/reasons';
import { dispatchCommand } from '../registry';
import { placeDeps } from '../workspaces/deps';
import {
  applyWorkspacesChange,
  buildWorkspacesMirror,
  DEFAULT_WORKSPACES_SYNC_STATE,
  GROWTH_METRICS_MAX,
  shownMetric,
  WorkspacesSync,
} from './workspaces-sync';
import type { WorkspacesSyncState } from './workspaces-sync';

// What was last sent to Ava Brain, and his changes to tell it of (desktop-port, wave 2: workspaces)
const stateStorage = createStorage<WorkspacesSyncState>('desktop-workspaces-sync', DEFAULT_WORKSPACES_SYNC_STATE, {
  storageEnum: StorageEnum.Local,
  liveUpdate: false,
});

/** Runs one of the panel's own growth commands, so the app's "Read now" and status are the panel's. */
async function run(message: Record<string, unknown>): Promise<Record<string, unknown>> {
  let reply: Record<string, unknown> = {};
  const found = await dispatchCommand(message, {
    requestId: crypto.randomUUID(),
    reply: answer => {
      reply = answer;
    },
  });
  if (!found) throw new Error('This browser’s Ava Copilot cannot do that yet. Update it.');
  if (reply.type === 'error') throw new Error(typeof reply.error === 'string' ? reply.error : 'It did not work.');
  return reply;
}

/** A product's numbers for the app: whether they can be read and why not, and the last two weeks, day by day. */
async function growthOf(profile: ProductProfile): Promise<MirrorGrowth> {
  const id = profile.workspaceId;
  // Only whether a token is saved, as the panel's status says it: the token never leaves the vault
  const status = (await run({ type: 'growth_status', workspaceId: id }).catch(() => ({}))) as {
    result?: { hasToken?: boolean };
  };
  const states = await growthStore.sourceStates(id);
  const known = await growthStore.knownMetrics(id);
  if (profile.agentApi?.baseUrl && !known.some(item => item.metric === 'signups')) {
    known.unshift({ metric: 'signups', source: 'product' });
  }
  const to = utcDay(Date.now());
  const from = shiftDay(to, -(MIRROR_GROWTH_DAYS - 1));
  const metrics = [];
  for (const { metric, source } of known.slice(0, GROWTH_METRICS_MAX)) {
    const answer = await queryMetric(growthStore, { productId: id, metric, from, to });
    metrics.push(shownMetric(answer, source, reasonText));
  }
  return {
    workspaceId: id,
    hasApi: Boolean(profile.agentApi?.baseUrl),
    hasToken: status.result?.hasToken === true,
    sources: states.slice(0, 5).map(state => ({
      source: state.source,
      status: state.status,
      reason: state.reason,
      reasonText: state.reason ? reasonText(state.reason).slice(0, 400) : '',
      detail: state.detail ? state.detail.slice(0, 300) : null,
      checkedAt: state.checkedAt,
      lastOkAt: state.lastOkAt,
    })),
    metrics,
  };
}

export const workspacesSync = new WorkspacesSync({
  read: async () => {
    const deps = placeDeps();
    const [workspaces, defaultId, items, placement, products] = await Promise.all([
      workspaceStore.list(),
      workspaceStore.getDefaultWorkspaceId(),
      deps.items.list(),
      workspacePlacement.state(),
      productStore.all(),
    ]);
    const growth: MirrorGrowth[] = [];
    for (const profile of Object.values(products)) growth.push(await growthOf(profile));
    const now = Date.now();
    const audience = audienceMirror(await audienceStore.all(), new Set(workspaces.map(item => item.id)), now);
    return buildWorkspacesMirror({ workspaces, defaultId, items, placement, products, growth, audience, now });
  },
  push: request => companionClient.workspacesPush(request),
  apply: change =>
    applyWorkspacesChange(
      {
        place: placeDeps(),
        setDefault: id => workspaceStore.setDefaultWorkspaceId(id),
        products: {
          get: id => productStore.forWorkspace(id),
          save: profile => productStore.save(profile),
          remove: id => productStore.remove(id),
        },
        readNow: async id => {
          await run({ type: 'growth_collect', workspaceId: id });
        },
        audience: audienceChange => applyAudienceChange(audienceCommandDeps(), audienceChange),
      },
      change,
    ),
  getState: async () => ({ ...DEFAULT_WORKSPACES_SYNC_STATE, ...(await stateStorage.get()) }),
  setState: state => stateStorage.set(state),
  now: Date.now,
});

// A change in the panel shows in the app on the next tick, not after the half-minute read
workspaceStore.subscribe(() => workspacesSync.markDirty());
productStore.subscribe(() => workspacesSync.markDirty());
placementStorage.subscribe(() => workspacesSync.markDirty());
audienceStore.subscribe(() => workspacesSync.markDirty());

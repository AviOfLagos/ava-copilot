import { AppError, toAppError } from '@extension/shared';
import { db, workspaceStore } from '@extension/storage';
import { createStorage } from '@extension/storage/lib/base/base';
import { StorageEnum } from '@extension/storage/lib/base/enums';
import { companionClient } from '../companion/client';
import { brainSettingsStore } from '../companion/state';
import { registerCompanionToolBridge } from '../integrations/companion';
import { connectorStore } from '../integrations/instance';
import {
  avaIdOf,
  DEFAULT_AVA_CONNECTORS_STATE,
  forgetAvaConnectors,
  mailStopsAfter,
  pushMailStops,
  syncAvaConnectors,
  toListed,
} from './ava-connectors';
import type { AvaConnectorsState } from './ava-connectors';

// Which of the app's connectors came here once (docs/desktop-app.md §7.13)
const stateStorage = createStorage<AvaConnectorsState>('ava-connectors-sync', DEFAULT_AVA_CONNECTORS_STATE, {
  storageEnum: StorageEnum.Local,
  liveUpdate: false,
});

const notFromApp = () =>
  new AppError('unavailable', 'This connector runs on your Mac through Ava Brain, which is not set up yet.', {
    retryable: false,
  });

const pairAgain = () =>
  new AppError('unavailable', 'Pair with Ava Brain again to use this connector.', { retryable: false });

/** Ava Brain refusing the token is "not paired" here: the user pairs again, which is not a sign-in to a service. */
async function viaBrain<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (thrown) {
    if (toAppError(thrown).kind === 'auth') throw pairAgain();
    throw thrown;
  }
}

/** The app's connectors run through Ava Brain: listing and calling them goes there, with no secret here. */
registerCompanionToolBridge({
  available: async () => (await brainSettingsStore.getSettings()).paired,
  async listTools(connector, { signal }) {
    const id = avaIdOf(connector);
    if (!id) throw notFromApp();
    const found = (await viaBrain(() => companionClient.avaConnectors(signal))).connectors.find(item => item.id === id);
    if (!found) throw new AppError('not_found', 'The Ava app no longer has this connector.', { retryable: false });
    if (found.status !== 'connected') {
      throw new AppError('unavailable', 'It is not connected in the Ava app: open the app’s Connections.', {
        retryable: false,
      });
    }
    return found.tools.map(toListed);
  },
  async callTool(connector, tool, args, { signal, approved, caller }) {
    const id = avaIdOf(connector);
    if (!id) throw notFromApp();
    // Ava Brain's hash of the tool as it was listed here: one that changed in the app since is refused there
    const hash = ((await stateStorage.get()).hashes ?? {})[`${connector.id}:${tool}`];
    const reply = await viaBrain(() =>
      companionClient.avaConnectorCall(
        {
          requestId: crypto.randomUUID(),
          id,
          tool,
          args,
          approved,
          ...(hash ? { hash } : {}),
          ...(caller ? { caller } : {}),
        },
        signal,
      ),
    );
    return { isError: reply.isError, content: reply.content };
  },
});

const syncDeps = () => ({
  store: connectorStore,
  getState: async () => ({ ...DEFAULT_AVA_CONNECTORS_STATE, ...(await stateStorage.get()) }),
  setState: (state: AvaConnectorsState) => stateStorage.set(state),
});

/** One paired tick (desktop-remote/register.ts). */
export async function avaConnectorsTick(): Promise<void> {
  await pushMailStops({
    since: async () => {
      const state = await stateStorage.get();
      return { at: state?.mailStopsAt ?? 0, email: state?.mailStopsEmail ?? '' };
    },
    newer: async (since, limit) =>
      mailStopsAfter(await db.teamSuppressed.filter(row => row.at >= since.at).toArray(), since, limit),
    send: request => viaBrain(() => companionClient.mailStop(request)),
    done: async ({ at, email }) =>
      stateStorage.set({
        ...DEFAULT_AVA_CONNECTORS_STATE,
        ...(await stateStorage.get()),
        mailStopsAt: at,
        mailStopsEmail: email,
      }),
  }).catch(() => undefined);
  try {
    await syncAvaConnectors({
      ...syncDeps(),
      fetch: async () => (await companionClient.avaConnectors()).connectors,
      workspaceIds: async () => (await workspaceStore.list()).map(workspace => workspace.id),
      now: Date.now,
    });
  } catch (thrown) {
    // Ava Brain no longer knows this browser: its connectors cannot be called, so they are not offered
    if (toAppError(thrown).kind === 'auth') await forgetAvaConnectors(syncDeps());
    throw thrown;
  }
}

/** The tick found the browser unpaired: nothing of the app's stays here. */
export function avaConnectorsUnpaired(): Promise<void> {
  return forgetAvaConnectors(syncDeps());
}

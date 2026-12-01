import { AppError } from '@extension/shared';
import { workspaceStore } from '@extension/storage';
import { createStorage } from '@extension/storage/lib/base/base';
import { StorageEnum } from '@extension/storage/lib/base/enums';
import { companionClient } from '../companion/client';
import { brainSettingsStore } from '../companion/state';
import { registerCompanionToolBridge } from '../integrations/companion';
import { connectorStore } from '../integrations/instance';
import { avaIdOf, DEFAULT_AVA_CONNECTORS_STATE, syncAvaConnectors, toListed } from './ava-connectors';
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

/** The app's connectors run through Ava Brain: listing and calling them goes there, with no secret here. */
registerCompanionToolBridge({
  available: async () => (await brainSettingsStore.getSettings()).paired,
  async listTools(connector, { signal }) {
    const id = avaIdOf(connector);
    if (!id) throw notFromApp();
    const found = (await companionClient.avaConnectors(signal)).connectors.find(item => item.id === id);
    if (!found) throw new AppError('not_found', 'The Ava app no longer has this connector.', { retryable: false });
    if (found.status !== 'connected') {
      throw new AppError('unavailable', 'It is not connected in the Ava app: open the app’s Connections.', {
        retryable: false,
      });
    }
    return found.tools.map(toListed);
  },
  async callTool(connector, tool, args, { signal, approved }) {
    const id = avaIdOf(connector);
    if (!id) throw notFromApp();
    const reply = await companionClient.avaConnectorCall(
      { requestId: crypto.randomUUID(), id, tool, args, approved },
      signal,
    );
    return { isError: reply.isError, content: reply.content };
  },
});

/** One paired tick (desktop-remote/register.ts). */
export async function avaConnectorsTick(): Promise<void> {
  await syncAvaConnectors({
    fetch: async () => (await companionClient.avaConnectors()).connectors,
    store: connectorStore,
    workspaceIds: async () => (await workspaceStore.list()).map(workspace => workspace.id),
    getState: async () => ({ ...DEFAULT_AVA_CONNECTORS_STATE, ...(await stateStorage.get()) }),
    setState: state => stateStorage.set(state),
    now: Date.now,
  });
}

import { db } from '@extension/storage';
import { createStorage } from '@extension/storage/lib/base/base';
import { StorageEnum } from '@extension/storage/lib/base/enums';
import { companionClient } from '../companion/client';
import { BrainAgentsSync, DEFAULT_BRAIN_HELD } from './brain-agents';
import type { BrainHeld } from './brain-agents';

// The agents whose schedules Ava Brain holds, and when it last said so (D7c)
const heldStorage = createStorage<BrainHeld>('brain-agents-held', DEFAULT_BRAIN_HELD, {
  storageEnum: StorageEnum.Local,
  liveUpdate: false,
});

export const brainAgentsSync = new BrainAgentsSync({
  agents: () => db.agents.toArray(),
  sync: agents => companionClient.agentsSync(agents),
  getHeld: async () => ({ ...DEFAULT_BRAIN_HELD, ...(await heldStorage.get()) }),
  setHeld: held => heldStorage.set(held),
  now: Date.now,
});

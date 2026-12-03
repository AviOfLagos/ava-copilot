// The files and links he added in the Ava app, taken into this knowledge base (docs/desktop-knowledge-memory.md,
// piece 3). The logic is in ./brain-knowledge-sync.ts; this file only wires it to the stores.
import { db, kbItemId } from '@extension/storage';
import { createStorage } from '@extension/storage/lib/base/base';
import { StorageEnum } from '@extension/storage/lib/base/enums';
import { companionClient } from '../companion/client';
import { getKnowledgeBase } from '../kb/shared';
import { BRAIN_SOURCE_PREFIX, BrainKnowledgeSync, DEFAULT_BRAIN_KNOWLEDGE_SYNC } from './brain-knowledge-sync';
import type { BrainKnowledgeSyncState } from './brain-knowledge-sync';

const stateStorage = createStorage<BrainKnowledgeSyncState>('brain-knowledge-sync', DEFAULT_BRAIN_KNOWLEDGE_SYNC, {
  storageEnum: StorageEnum.Local,
  liveUpdate: false,
});

const kb = () => {
  const found = getKnowledgeBase();
  if (!found) throw new Error('The knowledge base is not ready yet.');
  return found;
};

export const brainKnowledgeSync = new BrainKnowledgeSync({
  getState: async () => ({ ...DEFAULT_BRAIN_KNOWLEDGE_SYNC, ...(await stateStorage.get()) }),
  setState: state => stateStorage.set(state),
  fetch: keys => companionClient.ownKnowledge(keys),
  save: doc =>
    kb().saveDocument({
      sourceId: `${BRAIN_SOURCE_PREFIX}${doc.key}`,
      title: doc.title,
      // A page keeps its address; a file on the Mac its path, as a file link
      url:
        doc.from === 'link'
          ? doc.where
          : doc.where
            ? `file://${doc.where.split('/').map(encodeURIComponent).join('/')}`
            : '',
      text: doc.text,
      workspaceId: null,
    }),
  remove: key => kb().forget('page', `${BRAIN_SOURCE_PREFIX}${key}`),
  missing: async keys => {
    const found = await db.kbItems.bulkGet(keys.map(key => kbItemId('page', `${BRAIN_SOURCE_PREFIX}${key}`)));
    return new Set(keys.filter((_, i) => !found[i]));
  },
  now: Date.now,
});

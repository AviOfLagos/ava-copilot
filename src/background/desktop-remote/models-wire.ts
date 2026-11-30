import {
  agentModelStore,
  db,
  generalSettingsStore,
  lastDays,
  llmProviderStore,
  localDay,
  modelHealthStore,
  modelSettingsStore,
  speechToTextModelStore,
  usageStore,
} from '@extension/storage';
import { createStorage } from '@extension/storage/lib/base/base';
import { StorageEnum } from '@extension/storage/lib/base/enums';
import { companionClient } from '../companion/client';
import { buildModelsMirror, DEFAULT_MODELS_SYNC_STATE, ModelsSync } from './models-sync';
import type { ModelsSyncState } from './models-sync';

// What was last sent to Ava Brain and seen of Ava's model there (desktop-port, models)
const stateStorage = createStorage<ModelsSyncState>('desktop-models-sync', DEFAULT_MODELS_SYNC_STATE, {
  storageEnum: StorageEnum.Local,
  liveUpdate: false,
});

export const modelsSync = new ModelsSync({
  read: async () => {
    const now = Date.now();
    const [providers, catalog, health, settings, agentModels, speechToText, general, today] = await Promise.all([
      // Summaries: whether a key is saved, never the key
      llmProviderStore.getProviderSummaries(),
      db.modelCatalog.toArray(),
      modelHealthStore.getHealth(),
      modelSettingsStore.getSettings(),
      agentModelStore.getAllAgentModels(),
      speechToTextModelStore.getSpeechToTextModel(),
      generalSettingsStore.getSettings(),
      usageStore.getDay(localDay()),
    ]);
    const events = await db.usageEvents
      .where('day')
      .aboveOrEqual(lastDays(30, new Date(now))[0])
      .toArray();
    const mirror = buildModelsMirror({
      providers,
      catalog,
      health: health.providers,
      settings,
      agentModels,
      speechToText: speechToText ?? null,
      dailyCostCapUsd: general.dailyCostCapUsd ?? null,
      today,
      events,
      now,
    });
    return { mirror, providers, smart: settings.roles.smart ?? null };
  },
  push: request => companionClient.modelsPush(request),
  apply: async (change, providers) => {
    if (change.kind === 'role') {
      // A provider removed here since: nothing to choose
      if (change.target && !providers[change.target.providerId]) return;
      await modelSettingsStore.setRole(change.role, change.target);
      return;
    }
    // A key is sent by sendKey, never applied here
    if (change.kind === 'useKey') return;
    if (change.key === 'preferLocalLight') {
      await modelSettingsStore.updateSettings({ preferLocalLight: change.value });
      return;
    }
    const current = await modelSettingsStore.getSettings();
    await modelSettingsStore.updateSettings({ fallbackLocal: { ...current.fallbackLocal, enabled: change.value } });
  },
  sendKey: async (changeId, providerId) => {
    // Decrypted only here, in the background, and sent only to Ava Brain on this computer for the change he made
    const provider = await llmProviderStore.getProvider(providerId);
    const key = provider?.apiKey?.trim();
    const problem = !key
      ? 'Chrome has no key saved for this provider.'
      : key.length > 4000
        ? 'The key saved in Chrome is too long to send. Paste it in the app.'
        : null;
    await companionClient.modelsKey(problem ? { changeId, problem } : { changeId, key });
  },
  setSmart: target => modelSettingsStore.setRole('smart', target),
  getState: async () => ({ ...DEFAULT_MODELS_SYNC_STATE, ...(await stateStorage.get()) }),
  setState: state => stateStorage.set(state),
  now: Date.now,
});

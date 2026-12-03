import {
  aboutYouStore,
  appearanceSettingsStore,
  coreIdentityStore,
  generalSettingsStore,
  normalizeAboutYou,
  normalizeAppearance,
  normalizePersonalities,
  personalityStore,
  tracingSettingsStore,
  ttsSettingsStore,
  voiceIdentityStore,
} from '@extension/storage';
import type { AboutYouState, PersonalitiesState } from '@extension/storage';
import { createStorage } from '@extension/storage/lib/base/base';
import { StorageEnum } from '@extension/storage/lib/base/enums';
import { takeMemory } from '@src/shared/lib/protocol/companion';
import type { SettingsRecordName } from '@src/shared/lib/protocol/companion';
import { companionClient } from '../companion/client';
import { createLogger } from '../log';
import { DEFAULT_SETTINGS_SYNC_STATE, SettingsSync } from './settings-sync';
import type { SettingsSyncState } from './settings-sync';

// The records shared with the Ava app, by their chrome.storage key (docs/desktop-port.md §1)
type Value = Record<string, unknown>;
interface Shared {
  get: () => Promise<unknown>;
  // The app's record over the one here, repaired as the store repairs what it reads
  take: (current: Value, value: Value) => Promise<void>;
}

const STORES: Record<SettingsRecordName, Shared> = {
  'general-settings': {
    get: () => generalSettingsStore.getSettings(),
    take: (current, value) => generalSettingsStore.set({ ...current, ...value } as never),
  },
  'appearance-settings': {
    get: () => appearanceSettingsStore.getSettings(),
    take: (current, value) => appearanceSettingsStore.set(normalizeAppearance({ ...current, ...value })),
  },
  personalities: {
    get: () => personalityStore.getState(),
    take: (current, value) =>
      personalityStore.set(normalizePersonalities({ ...current, ...value } as Partial<PersonalitiesState>)),
  },
  'ava-core': {
    get: () => coreIdentityStore.getCore(),
    take: (current, value) => coreIdentityStore.set({ ...current, ...value } as never),
  },
  'tracing-settings': {
    get: () => tracingSettingsStore.getSettings(),
    take: (current, value) => tracingSettingsStore.set({ ...current, ...value } as never),
  },
  'tts-settings': {
    get: () => ttsSettingsStore.getSettings(),
    // Which answer was last read aloud stays this browser's own
    take: (current, value) => ttsSettingsStore.set({ ...current, ...value } as never),
  },
  'voice-identity': {
    get: () => voiceIdentityStore.getSettings(),
    take: async (_current, value) => voiceIdentityStore.updateSettings(value),
  },
  'about-you': {
    get: () => aboutYouStore.getState(),
    take: (current, value) => aboutYouStore.set(normalizeAboutYou({ ...current, ...value } as Partial<AboutYouState>)),
  },
};

const logger = createLogger('SettingsSync');

const stateStorage = createStorage<SettingsSyncState>('settings-sync-state', DEFAULT_SETTINGS_SYNC_STATE, {
  storageEnum: StorageEnum.Local,
  liveUpdate: false,
});

const read = async (name: SettingsRecordName): Promise<Value> => ({ ...((await STORES[name].get()) as Value) });

export const settingsSync = new SettingsSync({
  read,
  write: async (name, value) => STORES[name].take(await read(name), value),
  // In the store's own queue, so a fact Ava keeps in the browser at the same moment is not lost
  takeMemory: (incoming, newer, baseline, now) =>
    aboutYouStore.change(state => {
      const merged = normalizeAboutYou(
        takeMemory(state as unknown as Value, incoming, newer, baseline, now) as Partial<AboutYouState>,
      );
      return { state: merged, result: { ...(merged as unknown as Value) } };
    }),
  sync: request => companionClient.settingsSync(request),
  getState: async () => ({ ...DEFAULT_SETTINGS_SYNC_STATE, ...(await stateStorage.get()) }),
  setState: state => stateStorage.set(state),
  now: Date.now,
  warn: message => logger.warning(message),
});

chrome.storage.local.onChanged.addListener(changes => {
  for (const key of Object.keys(changes)) settingsSync.changed(key);
});

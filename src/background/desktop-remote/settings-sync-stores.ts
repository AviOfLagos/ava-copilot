import {
  aboutYouStore,
  appearanceSettingsStore,
  briefSettingsStore,
  inboxSettingsStore,
  meetingSettingsStore,
  recordingSettingsStore,
  roundsStore,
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
import { whatsappRemoteSettingsStore } from '../whatsapp-remote/state';
import type { WhatsAppRemoteSettings } from '../whatsapp-remote/state';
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

const logger = createLogger('SettingsSync');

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
  'meeting-settings': {
    get: () => meetingSettingsStore.getSettings(),
    take: (_current, value) => meetingSettingsStore.updateSettings(value),
  },
  'brief-settings': {
    get: () => briefSettingsStore.getSettings(),
    take: (_current, value) => briefSettingsStore.updateSettings(value),
  },
  'inbox-settings': {
    get: () => inboxSettingsStore.getSettings(),
    take: (_current, value) => inboxSettingsStore.updateSettings(value),
  },
  'recording-settings': {
    get: () => recordingSettingsStore.getSettings(),
    take: (_current, value) => recordingSettingsStore.updateSettings(value),
  },
  'whatsapp-remote-settings': {
    get: () => whatsappRemoteSettingsStore.getSettings(),
    take: async (_current, value) => {
      const next = await whatsappRemoteSettingsStore.update(value as Partial<WhatsAppRemoteSettings>);
      // Ava Brain keeps her quiet hours itself, as the panel's own change does (whatsapp-remote/register.ts)
      await companionClient
        .whatsappSetQuiet({ quietStart: next.quietStart, quietEnd: next.quietEnd })
        .catch(error => logger.warning('WhatsApp quiet hours did not reach Ava Brain', error));
    },
  },
  rounds: {
    get: () => roundsStore.get(),
    // Only whether rounds run is shared; the day's state stays this browser's
    take: async (_current, value) => {
      if (typeof value.enabled === 'boolean') await roundsStore.setEnabled(value.enabled);
    },
  },
};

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

import { describe, expect, it } from 'vitest';
import type { SettingsMigration } from '../../../../shared/lib/protocol/settings-ledger';
import { chromeSettingsAdapter, SETTINGS_BACKUP_KEY } from '../settings-migrate';
import { migrateSettings } from '../../../../shared/lib/protocol/settings-ledger';

/** chrome.storage.local in memory. */
function area(initial: Record<string, unknown>) {
  const data = new Map(Object.entries(structuredClone(initial)));
  return {
    data,
    get: async (key: string) => (data.has(key) ? { [key]: structuredClone(data.get(key)) } : {}),
    set: async (items: Record<string, unknown>) => {
      for (const [key, value] of Object.entries(items)) data.set(key, structuredClone(value));
    },
    remove: async (key: string) => void data.delete(key),
  };
}

describe("the extension's settings migrations", () => {
  const rename: SettingsMigration = {
    id: '2-tts',
    version: 2,
    store: 'extension.local',
    from: 'tts-settings',
    to: 'voice-identity',
    why: 'test',
  };

  it('moves a renamed key, keeps the old one, and keeps a copy of what it touched', async () => {
    const storage = area({ 'tts-settings': { rate: 1.2, later: true } });
    const adapter = chromeSettingsAdapter(storage as never, () => 4);
    const report = await migrateSettings(adapter, { migrations: [rename], version: 2, now: () => 4 });
    expect(report.ran).toEqual(['2-tts']);
    expect(storage.data.get('voice-identity')).toEqual({ rate: 1.2, later: true });
    expect(storage.data.get('tts-settings')).toEqual({ rate: 1.2, later: true });
    expect(storage.data.get('settings-ledger')).toEqual({ version: 2, applied: ['2-tts'], at: 4 });
    expect(storage.data.get(SETTINGS_BACKUP_KEY)).toEqual([
      { at: 4, copy: { 'tts-settings': { rate: 1.2, later: true }, 'voice-identity': undefined } },
    ]);
  });

  it('changes nothing a user has when there is nothing to migrate', async () => {
    const storage = area({ 'general-settings': { maxSteps: 40 } });
    await migrateSettings(chromeSettingsAdapter(storage as never), { migrations: [], version: 1, now: () => 1 });
    expect(storage.data.get('general-settings')).toEqual({ maxSteps: 40 });
  });
});
